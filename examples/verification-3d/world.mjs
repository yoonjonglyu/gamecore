// Shared by Node and the browser. This module intentionally has no platform imports.
import {
  Component, ComponentRegistry, WorldSerializer, createSimulationSession,
  captureRenderSnapshot3D, sampleRenderFrame3D, canonicalHash, sha256,
} from 'ryuis-gamecore';

export const stepMs = 50;
export const blocks = [[0, 0], [-320, -320], [320, 320], [320, -320], [-320, 320]];
export const room = 'relay-yard/1';
const rules = { room, blocks, halfBlock: 80, halfPlayer: 32, bound: 640, step: 16 };
const digest = canonicalHash(rules).value;

class Pose extends Component {
  x = -320;
  z = 0;
  yaw = 1;
  clip = 'idle';
  start = 0;
  hits = 0;
}

export function check(ok, message) {
  if (!ok) throw Error(message);
}

export function makeWorld(count = 1) {
  const registry = ComponentRegistry.createEmpty().register('pose', Pose);
  const order = [];
  const session = createSimulationSession({
    seed: 'relay-1', clock: { mode: 'realtime', stepUs: stepMs * 1000 },
    contentDigest: digest, schemaVersion: room,
    serializer: new WorldSerializer(registry),
    maxReceiptsPerActor: 8, rngStreams: ['default', 'signal'],
    // Explicit fixture envelope for 10k fully serialized poses.
    limits: { maxItems: 500000, maxBytes: 16000000 },
    commands: {
      move: { handler(direction, ctx) {
        order.push(ctx.tick + '/' + ctx.actor + '/' + ctx.seq);
        const p = ctx.world.getEntity(0).get(Pose);
        check(Number.isInteger(direction) && direction >= 0 && direction <= 4, 'invalid direction');
        const [dx, dz] = [[0,0],[1,0],[0,1],[-1,0],[0,-1]][direction];
        const x = p.x + dx * rules.step, z = p.z + dz * rules.step;
        const reach = rules.halfBlock + rules.halfPlayer;
        const blocked = Math.max(Math.abs(x), Math.abs(z)) > rules.bound - rules.halfPlayer ||
          blocks.some(([bx, bz]) => Math.abs(x - bx) < reach && Math.abs(z - bz) < reach);
        if (direction) p.yaw = [0, 1, 0, -1, 2][direction];
        if (blocked) p.hits++;
        else { p.x = x; p.z = z; }
        const clip = blocked ? 'bump' : direction ? 'walk' : 'idle';
        if (clip !== p.clip) { p.clip = clip; p.start = ctx.tick; }
      } },
      signal: { handler(_, ctx) {
        order.push(ctx.tick + '/' + ctx.actor + '/' + ctx.seq);
        ctx.world.blackboard.set('signal', ctx.rng('signal').nextUint32());
      } },
    },
  });
  const side = Math.ceil(Math.sqrt(count - 1));
  for (let i = 0; i < count; i++) {
    const p = new Pose();
    if (i) {
      p.x = Math.round(((i - 1) % side + 0.5) * 1200 / side) - 600;
      p.z = Math.round((Math.floor((i - 1) / side) + 0.5) * 1200 / side) - 600;
    }
    session.world.createEntity().add(p);
  }
  return { session, order };
}

export function scripted(t) {
  return [1, 4, 1, 2, 3, 2, 3, 4][Math.floor((t - 1) / 28) % 8];
}

export function queue(s, tick, direction) {
  // Ingress deliberately reverses actor order.
  for (const [type, actor, payload] of [['signal', 'B', null], ['move', 'A', direction]]) {
    const r = s.submit({ type, actor, payload, seq: tick, tick });
    check(r.ok, r.message);
  }
}

export function runTick(w, direction, queued = false) {
  const { session: s, order } = w, tick = s.tick + 1;
  order.length = 0;
  if (!queued) queue(s, tick, direction);
  const result = s.step();
  check(result.ok, result.message);
  check(order.join(',') === tick + '/A/' + tick + ',' + tick + '/B/' + tick, 'command order at ' + tick);
  return result.value[0].stateHash;
}

export function restore(data, count = 1) {
  const w = makeWorld(count);
  const r = w.session.restoreCheckpoint(data);
  check(r.ok, r.message);
  return w;
}

export function capture(w) {
  return captureRenderSnapshot3D(w.session, room, entity => {
    const p = entity.components[0].data;
    const angle = p.yaw * Math.PI / 4;
    return {
      asset: entity.id ? 'beacon' : 'courier', revision: '1',
      position: [p.x / 100, 0, p.z / 100],
      rotation: [0, Math.sin(angle), 0, Math.cos(angle)],
      animation: { clip: p.clip, startTick: p.start, durationTicks: p.clip === 'walk' ? 10 : 24, loop: true },
    };
  });
}
export const sample = sampleRenderFrame3D;
export const hits = w => w.session.world.getEntity(0).get(Pose).hits;

export function verify(ticks = 10000) {
  const cut = Math.floor(ticks / 2);
  let w = makeWorld(), resume = makeWorld();
  const hashes = [], commands = [];
  let bytes = 0;
  for (let t = 1; t <= ticks; t++) {
    const direction = scripted(t);
    const a = runTick(w, direction);
    const b = runTick(resume, direction, t === cut + 1);
    check(a === b && w.order.join() === resume.order.join(), 'split mismatch at ' + t);
    hashes.push(a);
    commands.push(...w.order);
    if (t === cut) {
      queue(resume.session, t + 1, scripted(t + 1));
      const json = JSON.stringify(resume.session.captureCheckpoint());
      bytes = new TextEncoder().encode(json).length;
      resume = restore(json);
      check(resume.session.computeStateHash() === a && resume.session.pendingInputCount === 2, 'restore mismatch');
    }
  }
  return { ticks, cut, bytes, hits: hits(w), commands: commands.length, final: hashes.at(-1),
    hashTrace: sha256(hashes.join('\n')), orderTrace: sha256(commands.join('\n')) };
}
