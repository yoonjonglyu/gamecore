import { describe, expect, it } from 'vitest';
import { World, WorldSerializer, SaveManager, SnapshotBuffer, WorldDiffer, FixedStepRunner, ReplayRecorder, Component, ComponentRegistry } from '../src/index';
import { hmacSha256 } from '../src/serialization/crypto';

describe('Release determinism regression cases', () => {
  it('restores allocator watermark after a high ID is removed, including signed saves and pending removals', () => {
    const w = new World({seed: 42});
    w.createEntity();
    const removed = w.createEntity();
    w.removeEntity(removed.id);
    const serializer = new WorldSerializer();
    const data = serializer.serialize(w, { includePrngState: true });
    expect(data.entities.map(e => e.id)).toEqual([0]);
    expect(data.nextEntityId).toBe(2);
    const restored = new World({seed: 42});
    const save = SaveManager.serialize(w, 'key', undefined, {includePrngState:true});
    expect(SaveManager.deserialize(save, restored, 'key', {clearWorld:true}).success).toBe(true);
    expect(restored.hash()).toBe(w.hash());
    expect(restored.createEntity().id).toBe(w.createEntity().id);
  });

  it('loads legacy signatures and uses highest remaining ID fallback without invalidating existing state', () => {
    const w = new World({seed:42}); w.createEntityWithId(5);
    const legacy = new WorldSerializer().serialize(w, {includePrngState:true});
    delete legacy.nextEntityId;
    const timestamp = 123;
    const checksum = hmacSha256(`v:1|t:${timestamp}|data:${JSON.stringify(legacy)}`, 'key');
    const restored = new World({seed:42});
    expect(SaveManager.deserialize(JSON.stringify({version:1,timestamp,data:legacy,checksum}),restored,'key',{clearWorld:true}).success).toBe(true);
    expect(restored.createEntity().id).toBe(6);
    restored.createEntityWithId(100);
    new WorldSerializer().deserialize({...legacy,nextEntityId:10},restored);
    expect(restored.createEntity().id).toBe(101);
  });

  it('includes allocator in reconciliation even if no new entities survive in a delta', () => {
    const server = new World({seed:42}), client = new World({seed:42});
    server.createEntity(); client.createEntity();
    const snapshot = WorldDiffer.captureSnapshot(server);
    server.removeEntity(server.createEntity().id); server.flushRemovals();
    const delta = WorldDiffer.createDelta(snapshot,server);
    WorldDiffer.applyDelta(client,delta);
    expect(client.hash()).toBe(server.hash());
    expect(client.createEntity().id).toBe(server.createEntity().id);
  });

  it('isolates nested snapshot state from source, restored world, and public accessor mutation', () => {
    const w = new World({seed:42}); const value={hp:1,items:[{id:2}]};
    w.blackboard.set('nested',value);
    const snapshots=new SnapshotBuffer();
    const capture=snapshots.capture(0,w);
    capture.state.blackboard!.nested.hp=77;
    value.hp=99; value.items[0].id=9;
    expect(snapshots.restore(0,w)).toBe(true);
    expect(w.blackboard.get('nested')).toEqual({hp:1,items:[{id:2}]});
    w.blackboard.get<any>('nested').items[0].id=55;
    snapshots.getLatest()!.state.blackboard!.nested.hp=100;
    expect(snapshots.restore(0,w)).toBe(true);
    expect(w.blackboard.get('nested')).toEqual({hp:1,items:[{id:2}]});
  });

  it('restores nested custom component data without aliasing historical state', () => {
    class Nested extends Component { public detail={items:[{amount:1}]}; }
    const serializer=new WorldSerializer(new ComponentRegistry().register('Nested',Nested));
    const w=new World({seed:42});const entity=w.createEntity();entity.add(new Nested());
    const b=new SnapshotBuffer({serializer});b.capture(0,w);
    entity.get(Nested)!.detail.items[0].amount=99;
    expect(b.restore(0,w)).toBe(true);
    expect(w.getEntity(entity.id)!.get(Nested)!.detail.items[0].amount).toBe(1);
    w.getEntity(entity.id)!.get(Nested)!.detail.items[0].amount=77;
    b.restore(0,w);
    expect(w.getEntity(entity.id)!.get(Nested)!.detail.items[0].amount).toBe(1);
  });

  it('detects allocator-only divergence when reconciling without a hash', () => {
    const server=new World({seed:42}), client=new World({seed:42});
    server.createEntity(); client.createEntity();
    const buffer=new SnapshotBuffer(); const runner=new FixedStepRunner(client);
    buffer.capture(0,client,runner);
    server.removeEntity(server.createEntity().id); server.flushRemovals();
    const result=buffer.reconcile({serverTick:0,serverState:new WorldSerializer().serialize(server),world:client,runner});
    expect(result.matched).toBe(false);
    expect(client.nextEntityId).toBe(server.nextEntityId);
  });

  it('replays fixed ticks independently of timescale and preserves actorId', () => {
    const create=()=>{const world=new World({seed:42});world.timeScale=2;
      world.schedule(20,()=>world.blackboard.set('fired',true));
      const runner=new FixedStepRunner(world,{stepMs:16});
      runner.commands.register('actor',(p,c)=>world.blackboard.set('actor',c.actorId??'missing'));
      return runner;};
    const r=create(), rec=new ReplayRecorder(42);r.setRecorder(rec,1);
    r.commands.enqueue('actor',{}, {actorId:'player',tick:1});r.step(1);
    const playback=create();const result=playback.replay(rec.toJSON());
    expect(result.desynced).toBe(false);expect(playback.world.blackboard.get('actor')).toBe('player');
    expect(playback.world.blackboard.hasFlag('fired')).toBe(false);
    expect(playback.world.timeScale).toBe(2);
    expect(playback.world.hash()).toBe(r.world.hash());
  });

  it('records the original payload before mutating middleware and preserves same-tick command order', () => {
    const create=()=>{const world=new World({seed:42});const r=new FixedStepRunner(world);
      r.commands.addMiddleware(c=>{c.payload.amount+=1;return true;});
      r.commands.register('add',(p)=>{world.blackboard.set('values',[...(world.blackboard.get<number[]>('values',[])??[]),p.amount]);p.amount+=100;});
      return r;};
    const live=create();const rec=new ReplayRecorder(42);live.setRecorder(rec,1);
    live.commands.enqueue('add',{amount:1},{tick:1});
    live.commands.enqueue('add',{amount:3},{tick:1});live.step();
    const playback=create();
    expect(playback.replay(rec.toJSON()).desynced).toBe(false);
    expect(playback.world.blackboard.get('values')).toEqual([2,4]);
  });

  it('verifies older replay checkpoints with legacy hash schema', () => {
    const first=new World({seed:42});first.createEntity();first.update(16);
    const legacy={seed:42,version:'1.2.0',timestamp:123,actions:[],checkpoints:[{tick:1,stateHash:first.hash({includeEntityIdCounter:false})}]};
    const second=new World({seed:42});second.createEntity();
    expect(new FixedStepRunner(second).replay(legacy).desynced).toBe(false);
  });
});
