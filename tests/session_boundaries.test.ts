import { describe, expect, it } from 'vitest';
import {
  createSimulationSession, SessionPatchLog, applySessionPatch, canonicalHash,
  System, StatsComponent, Component, type Checkpoint,
} from '../src';

function session(seed = 'same') {
  return createSimulationSession<{ emit: null, save: null }>({
    seed, clock: { mode: 'turn' },
    commands: {
      emit: { handler: (_, ctx) => { ctx.enqueueInternal('save', null); } },
      save: { handler: (_, ctx) => { ctx.world.blackboard.set('seq', ctx.seq); } },
    },
  });
}
const input = (tick: number) => ({ type: 'emit' as const, payload: null, seq: tick, tick, actor: 'a' });
function rehash(cp: Checkpoint) {
  const { state, hashSchema, manifestId, clock } = cp;
  const h = canonicalHash({ state, hashSchema, manifestId, clock });
  if (!h.ok) throw Error(h.message);
  cp.stateHash = h.value;
  return cp;
}

describe('committed session boundaries', () => {
  it('preserves the internal sequence after the last pending input was consumed, including patches', () => {
    const live = session(), resumed = session(), replica = session();
    const log = new SessionPatchLog();
    log.record(live);
    live.submit(input(1));
    live.step(2);
    expect(resumed.restoreCheckpoint(log.record(live)).ok).toBe(true);
    expect(applySessionPatch(replica, log.createPatch(0, 2)!).ok).toBe(true);
    for (const s of [live, resumed, replica]) {
      s.submit(input(3));
      s.step(2);
      expect(s.world.blackboard.get('seq')).toBe(2);
      expect(s.computeStateHash()).toBe(live.computeStateHash());
    }
  });

  it('rejects a different seed before lazy stream creation', () => {
    expect(session('other').restoreCheckpoint(session().captureCheckpoint()).ok).toBe(false);
  });

  it('rejects bad ingress including a changed future payload before touching live state', () => {
    const s = session();
    s.submit(input(2));
    const before = s.captureCheckpoint();
    for (const invalid of [null, input(1), { ...input(2), payload: 5 }, { ...input(2), type: 'missing' }]) {
      const cp = s.captureCheckpoint();
      cp.ingress.future[0] = invalid as any;
      expect(s.restoreCheckpoint(cp).ok).toBe(false);
      expect(s.generation).toBe(0);
      expect(s.captureCheckpoint()).toEqual(before);
    }
    expect(s.submit({ ...input(3), actor: '__proto__' }).ok).toBe(false);
  });

  it('rejects missing RNG, duplicate entities and lossy component reconstruction even with matching hashes', () => {
    const s = session();
    const e = s.world.createEntity().add(new StatsComponent({ hp: 5, maxHp: 5 }));
    for (const mutate of [
      (cp: Checkpoint) => { delete cp.state.rng.default; },
      (cp: Checkpoint) => { cp.state.rng.default.inc = '2'; },
      (cp: Checkpoint) => { const a = (cp.state.world as any).entities; a.push(a[0]); },
      (cp: Checkpoint) => { (cp.state.world as any).entities[0].components[0].type = 'unknown'; },
    ]) {
      const cp = s.captureCheckpoint();
      mutate(cp);
      expect(s.restoreCheckpoint(rehash(cp)).ok).toBe(false);
      expect(s.world.getEntity(e.id)).toBe(e);
    }
  });

  it('never silently drops an unregistered component', () => {
    class Custom extends Component { value = 2; }
    const s = session();
    s.world.createEntity().add(new Custom());
    expect(() => s.captureCheckpoint()).toThrow(/component/i);
  });

  it('rolls back failed codec imports without replacing live references or notifying observers', () => {
    class Counter extends System { query = []; update() {} }
    let counter = 0;
    const s = createSimulationSession({
      seed: 4, clock: { mode: 'turn' },
      systems: [{
        system: new Counter(),
        spec: { id: 'counter', phase: 'resolve', state: { codec: 'v1' }, requires: [], after: [], reads: [], writes: [] },
        codec: { id: 'v1', exportState: () => counter, importState: n => {
          counter = n;
          if (n === 9) throw Error('invalid counter');
        } },
      }],
    });
    const bad = s.captureCheckpoint();
    bad.state.systems.counter = 9;
    const e = s.world.createEntity();
    s.world.blackboard.set('live', true);
    const before = s.captureCheckpoint();
    let calls = 0;
    s.world.subscribe(() => calls++);
    expect(s.restoreCheckpoint(rehash(bad))).toMatchObject({ ok: false, code: 'codec_error' });
    expect(s.captureCheckpoint()).toEqual(before);
    expect(s.world.getEntity(e.id)).toBe(e);
    expect(calls).toBe(0);
  });

  it('keeps fractional frame time across checkpoint boundaries', () => {
    const make = () => createSimulationSession({ seed: 1, clock: { mode: 'realtime', stepUs: 10 } });
    const a = make(), b = make();
    a.advance(0.0004);
    expect(b.restoreCheckpoint(a.captureCheckpoint()).ok).toBe(true);
    for (let i = 1; i < 25; i++) b.advance(0.0004);
    expect(b.tick).toBe(1);
    expect(b.remainderUs).toBe(0);
  });

  it('isolates history, rejects malformed patches and discards covered client inputs only', () => {
    const a = session(), b = session(), log = new SessionPatchLog();
    log.record(a);
    a.step(2);
    const copy = log.record(a);
    copy.state.tick = 900;
    const p = log.createPatch(0, 2)!;
    expect(p.tail.tick).toBe(2);
    b.submit(input(1));
    b.submit(input(3));
    for (const bad of [
      { ...p, tick: 5 },
      { ...p, tail: { ...p.tail, tasks: undefined } },
      { ...p, ops: [{ op: 'boardSet', key: '__proto__', value: {} }] },
    ]) {
      expect(applySessionPatch(b, bad as any).ok).toBe(false);
      expect(b.tick).toBe(0);
    }
    expect(applySessionPatch(b, p).ok).toBe(true);
    expect(b.pendingInputCount).toBe(1);
    b.step(2);
    expect(b.world.blackboard.get('seq')).toBe(1);
  });
  it('replicates system enabled flags', () => {
    class Count extends System {
      query = [];
      calls = 0;
      update() { this.calls++; }
    }
    function make() {
      const system = new Count();
      const s = createSimulationSession({ seed: 1, clock: { mode: 'turn' }, systems: [{
        system, spec: { id: 'count', phase: 'decision', state: 'stateless', requires: [], after: [], reads: [], writes: [] },
      }] });
      return { s, system };
    }
    const a = make(), b = make(), log = new SessionPatchLog();
    log.record(a.s);
    a.system.enabled = false;
    a.s.step();
    log.record(a.s);
    expect(applySessionPatch(b.s, log.createPatch(0, 1)!).ok).toBe(true);
    b.s.step();
    expect(b.system.calls).toBe(0);
  });

  it('keeps tasks detached and rejects unsafe deadlines', () => {
    const observed: number[] = [];
    const s = createSimulationSession({ seed: 1, clock: { mode: 'turn' },
      taskHandlers: { run: args => { observed.push((args as any).n++); } } });
    const result = s.scheduleTicks(1, 'run', { n: 1 }, { everyTicks: 1, remaining: 2 });
    if (!result.ok) throw Error(result.message);
    (result.value.args as any).n = 500;
    s.step(2);
    expect(observed).toEqual([1, 1]);
    expect(s.scheduleTicks(Number.MAX_SAFE_INTEGER, 'run').ok).toBe(false);
  });

  it('refuses reentrant ticks and restores the last trusted checkpoint after a failed tick', () => {
    let nested = true;
    const s = createSimulationSession<{ fail: null }>({
      seed: 4, clock: { mode: 'turn' },
      commands: { fail: { handler: (_, ctx) => {
        ctx.world.createEntity();
        if (s.tick === 1) nested = s.debugStep().ok;
        throw Error('fault');
      } } },
    });
    const base = s.captureCheckpoint();
    s.submit({ ...input(1), type: 'fail' });
    expect(s.step().ok).toBe(false);
    expect(nested).toBe(false);
    expect(() => s.captureCheckpoint()).toThrow();
    expect(s.restoreCheckpoint(base).ok).toBe(true);
    expect(s.world.entityCount).toBe(0);
    expect(s.step().ok).toBe(true);
  });

  it('does not let JSON coerce non-finite component fields into null', () => {
    const s = session();
    const stats = new StatsComponent();
    s.world.createEntity().add(stats);
    stats.hp = NaN;
    expect(() => s.captureCheckpoint()).toThrow();
  });

  it('allows pending commands to outlive receipts without accepting them twice', () => {
    const make = () => createSimulationSession({ seed: 1, clock: { mode: 'turn' },
      maxReceiptsPerActor: 1, commands: { emit: { handler: (_, ctx) => { ctx.world.blackboard.increment('hits'); } } } });
    const a = make(), b = make();
    const delayed = { ...input(1), tick: 4 };
    a.submit(delayed);
    a.submit(input(2));
    expect(b.restoreCheckpoint(a.captureCheckpoint()).ok).toBe(true);
    expect(b.submit(delayed).ok).toBe(false);
    b.step(4);
    expect(b.world.blackboard.get('hits')).toBe(2);
  });
  it('rejects registering the same mutable instance under two IDs', () => {
    class Marker extends System { query = []; update() {} }
    const system = new Marker();
    expect(() => createSimulationSession({
      seed: 1, clock: { mode: 'turn' },
      systems: ['a', 'b'].map(id => ({
        system, spec: { id, phase: 'index' as const, state: 'stateless' as const,
          requires: [], after: [], reads: [], writes: [] },
      })),
    })).toThrow(/instance/);
  });
});
