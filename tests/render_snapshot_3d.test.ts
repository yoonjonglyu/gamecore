import { describe, expect, it } from 'vitest';
import {
  Component, ComponentRegistry, WorldSerializer, createSimulationSession,
  type SerializedEntity, type RenderPose3D, SessionPatchLog, applySessionPatch,
} from '../src';
import { captureRenderSnapshot3D, sampleRenderFrame3D, SpatialHashGrid3D } from '../src/entries/spatial';

class Model extends Component {
  x = 0;
  revision = 'v1';
  sign = 1;
}

function make() {
  const registry = ComponentRegistry.createEmpty().register('Model', Model);
  const session = createSimulationSession({
    seed: 1, clock: { mode: 'realtime', stepUs: 10_000 },
    serializer: new WorldSerializer(registry),
  });
  session.world.createEntity().add(new Model());
  return session;
}

function project(e: SerializedEntity): RenderPose3D | undefined {
  const data = e.components.find(c => c.type === 'Model')?.data;
  if (!data) return;
  const sign = Number(data.sign);
  return {
    asset: 'robot', revision: String(data.revision), position: [Number(data.x), 2, 3],
    rotation: [0, sign, 0, sign],
    animation: { clip: 'walk', startTick: 0, durationTicks: 2, loop: true },
  };
}

describe('headless presentation adapter', () => {
  it('projects detached state, converts axes, interpolates antipodal quaternions and drives a clip by tick', () => {
    const s = make();
    const first = captureRenderSnapshot3D(s, 'one', project);
    const model = s.world.getEntity(0)!.get(Model)!;
    model.x = 4;
    model.sign = -1;
    s.advance(15);
    const before = s.captureCheckpoint();
    const next = captureRenderSnapshot3D(s, 'one', project);
    const [z] = sampleRenderFrame3D(first, next, s.alpha, { unit: 'centimeter', coordinateSystem: 'right-handed-z-up' });
    expect(z.position).toEqual([200, -300, 200]);
    expect(z.rotation[2]).toBeCloseTo(Math.SQRT1_2);
    expect(z.rotation[3]).toBeCloseTo(Math.SQRT1_2);
    expect(z.animation).toEqual({ clip: 'walk', progress: 0.25 });
    const [left] = sampleRenderFrame3D(first, next, 0.5, { unit: 'meter', coordinateSystem: 'left-handed-y-up' });
    expect(left.position).toEqual([2, 2, -3]);
    expect(left.rotation[1]).toBeCloseTo(-Math.SQRT1_2);
    expect(first.poses[0].position[0]).toBe(0);
    expect(Object.isFrozen(next.poses[0].position)).toBe(true);
    expect(s.captureCheckpoint()).toEqual(before);
    expect(() => sampleRenderFrame3D(first, next, NaN)).toThrow();
    expect(() => captureRenderSnapshot3D(s, 'one', e => ({ ...project(e)!, rotation: [0, 0, 0, 0] }))).toThrow();
  });

  it('snaps through corrections and asset replacement, removes despawns and resumes loop phase', () => {
    const s = make(), replica = make();
    const log = new SessionPatchLog();
    log.record(s);
    const start = captureRenderSnapshot3D(replica, 'one', project);
    const m = s.world.getEntity(0)!.get(Model)!;
    m.x = 8;
    s.step();
    log.record(s);
    expect(applySessionPatch(replica, log.createPatch(0, 1)!).ok).toBe(true);
    const correction = captureRenderSnapshot3D(replica, 'one', project);
    expect(sampleRenderFrame3D(start, correction, 0)[0].position[0]).toBe(8);
    const prior = captureRenderSnapshot3D(s, 'one', project);
    m.x = 12;
    m.revision = 'v2';
    s.step();
    const updated = captureRenderSnapshot3D(s, 'one', project);
    const [instance] = sampleRenderFrame3D(prior, updated, 0.25);
    expect(instance).toMatchObject({ revision: 'v2', position: [12, 2, 3], animation: { progress: 0 } });
    s.world.removeEntity(0);
    s.step();
    expect(sampleRenderFrame3D(updated, captureRenderSnapshot3D(s, 'one', project), 0)).toEqual([]);
  });

  it('bounds work for unsafe cell indices and sparse queries', () => {
    const grid = new SpatialHashGrid3D({ cellSize: 0.01 });
    grid.insert({ id: 1, x: 1e18, y: 0, z: 0 });
    grid.insert({ id: 2, x: 0, y: 0, z: 0 });
    expect(grid.queryRadius(1e18, 0, 0, 1).map(n => n.id)).toEqual([1]);
    expect(grid.queryAABB(1e18, 0, 0, -1e18, 0, 0).map(n => n.id)).toEqual([1, 2]);
    expect(grid.findNearest(0, 0, 0, NaN)).toBeUndefined();
  });
});
