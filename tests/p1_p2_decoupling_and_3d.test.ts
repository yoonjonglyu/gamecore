import { describe, it, expect } from 'vitest';
import {
  World,
  Component,
  ComponentRegistry,
  WorldSerializer,
  SeededRandom,
  StatsComponent,
  PositionComponent,
  SpatialHashGrid3D,
  createSimulationSession,
  SessionPatchLog,
  applySessionPatch,
} from '../src/index';

class CustomCounterComponent extends Component {
  constructor(public count = 0) {
    super();
  }
}

describe('P1 / ADR 04 — Modular Codec Registration & World Decoupling', () => {
  it('supports empty ComponentRegistry with explicit modular registration and World injection', () => {
    const empty = ComponentRegistry.createEmpty();
    expect(empty.getType('StatsComponent')).toBeUndefined();

    empty.register(
      'CustomCounter',
      CustomCounterComponent,
      (c) => ({ count: c.count }),
      (d) => new CustomCounterComponent(d.count as number),
    );

    const worldA = new World({ seed: 7, componentRegistry: empty });
    const e1 = worldA.createEntity('counter');
    e1.add(new CustomCounterComponent(42));

    const serializer = new WorldSerializer(empty);
    const json = serializer.toJSON(worldA, { includePrngState: true });

    const worldB = new World({ seed: 999, componentRegistry: empty });
    serializer.deserialize(json, worldB, { clearWorld: true });

    expect(worldB.getEntity(e1.id)?.get(CustomCounterComponent)?.count).toBe(42);
    expect(worldB.hash()).toBe(worldA.hash());
  });
});

describe('P2 / ADR 05 — SpatialHashGrid3D Determinism & Brute-Force Parity', () => {
  it('matches brute-force scan across dense & negative 3D coordinates with (distanceSq, id) tie-breaking', () => {
    const rng = new SeededRandom('spatial3d-parity-seed');
    const grid = new SpatialHashGrid3D({
      cellSize: 8,
      unit: 'meter',
      coordinateSystem: 'right-handed-y-up',
    });

    expect(grid.unit).toBe('meter');
    expect(grid.coordinateSystem).toBe('right-handed-y-up');

    const objects: Array<{ id: number; x: number; y: number; z: number }> = [];
    // Include exact tie-breaking points at equal distance from origin
    objects.push({ id: 500, x: 3, y: 0, z: 4 });
    objects.push({ id: 501, x: -3, y: 0, z: 4 });
    objects.push({ id: 502, x: 0, y: 4, z: -3 });

    for (let i = 0; i < 200; i++) {
      objects.push({
        id: i,
        x: rng.nextFloat(-40, 40),
        y: rng.nextFloat(-40, 40),
        z: rng.nextFloat(-40, 40),
      });
    }

    for (const o of objects) {
      grid.insert(o);
    }

    // 1. Tie-breaking verification at origin (distanceSq = 25 -> sorted by id ascending)
    const originNeighbors = grid.queryRadius(0, 0, 0, 5.001);
    const tied = originNeighbors.filter((n) => n.distanceSq === 25).map((n) => n.id);
    expect(tied).toEqual([500, 501, 502]);

    // 2. Randomized queryRadius & queryAABB parity against brute-force
    for (let q = 0; q < 20; q++) {
      const qx = rng.nextFloat(-35, 35);
      const qy = rng.nextFloat(-35, 35);
      const qz = rng.nextFloat(-35, 35);
      const radius = rng.nextFloat(3, 18);

      const gridRes = grid.queryRadius(qx, qy, qz, radius);
      const bruteRes = objects
        .map((o) => {
          const dx = o.x - qx;
          const dy = o.y - qy;
          const dz = o.z - qz;
          const distanceSq = dx * dx + dy * dy + dz * dz;
          return { ...o, distanceSq, distance: Math.sqrt(distanceSq) };
        })
        .filter((o) => o.distanceSq <= radius * radius)
        .sort((a, b) => (a.distanceSq !== b.distanceSq ? a.distanceSq - b.distanceSq : a.id - b.id));

      expect(gridRes.map((n) => n.id)).toEqual(bruteRes.map((n) => n.id));

      const nearest = grid.findNearest(qx, qy, qz, radius);
      expect(nearest?.id).toBe(bruteRes[0]?.id);

      const aabbGrid = grid.queryAABB(qx - 6, qy - 6, qz - 6, qx + 6, qy + 6, qz + 6);
      const aabbBrute = objects
        .filter(
          (o) =>
            o.x >= qx - 6 && o.x <= qx + 6 &&
            o.y >= qy - 6 && o.y <= qy + 6 &&
            o.z >= qz - 6 && o.z <= qz + 6,
        )
        .sort((a, b) => a.id - b.id);

      expect(aabbGrid.map((o) => o.id)).toEqual(aabbBrute.map((o) => o.id));
    }

    // 3. Move & remove consistency
    grid.update(500, 100, 100, 100);
    expect(grid.queryRadius(0, 0, 0, 5.001).some((n) => n.id === 500)).toBe(false);
    expect(grid.findNearest(100, 100, 100, 1)?.id).toBe(500);
    expect(grid.remove(500)).toBe(true);
    expect(grid.has(500)).toBe(false);
  });
});

describe('Section 9 — Multi-Seed 3-Way Parity (Continuous vs Checkpoint vs Patch Stream)', () => {
  it('maintains identical stateHash across 10 seeds for continuous, split-checkpoint, and patch-replicated sessions', () => {
    type SimActions = {
      spawn: { hp: number; x: number; y: number };
      tick_act: { seedStep: number };
    };

    const createSim = (seed: string) =>
      createSimulationSession<SimActions>({
        seed,
        clock: { mode: 'turn' },
        rngStreams: ['default', 'sim'],
        commands: {
          spawn: {
            handler: (p, ctx) => {
              const e = ctx.world.createEntity('agent');
              e.add(new StatsComponent({ hp: p.hp, maxHp: p.hp, atk: 8, def: 2, speed: 10 }));
              e.add(new PositionComponent(p.x, p.y));
            },
          },
          tick_act: {
            handler: (_p, ctx) => {
              const r = ctx.rng('sim');
              const ents = ctx.world.entities;
              if (ents.length === 0) return;
              const chosen = ents[r.nextInt(0, ents.length - 1)];
              const st = chosen.get(StatsComponent);
              if (st) st.hp = Math.max(1, st.hp - r.nextInt(1, 5));
              const pos = chosen.get(PositionComponent);
              if (pos) {
                pos.x += r.nextInt(-1, 1);
                pos.y += r.nextInt(-1, 1);
              }
            },
          },
        },
      });

    for (let s = 1; s <= 10; s++) {
      const seed = `parity-seed-${s}`;
      const continuous = createSim(seed);
      const patchedReplica = createSim(seed);
      const log = new SessionPatchLog({ sessionId: seed, maxHistoryTicks: 16 });

      const cp0 = log.record(continuous);
      const splitSession = createSim(seed);
      patchedReplica.restoreCheckpoint(cp0);
      log.ackConsumer('replica', 0, cp0.stateHash);

      for (let t = 1; t <= 6; t++) {
        if (t <= 3) {
          continuous.submit({
            type: 'spawn',
            actor: 'sys',
            seq: t * 2 - 1,
            tick: t,
            payload: { hp: 50 + t * 10, x: t, y: -t },
          });
        }
        continuous.submit({
          type: 'tick_act',
          actor: 'sys',
          seq: t * 2,
          tick: t,
          payload: { seedStep: t },
        });

        continuous.step(1);
        const checkpoint = log.record(continuous);
        if (t === 3) expect(splitSession.restoreCheckpoint(checkpoint).ok).toBe(true);
        if (t > 3) {
          expect(splitSession.submit({
            type: 'tick_act', actor: 'sys', seq: t * 2, tick: t, payload: { seedStep: t },
          }).ok).toBe(true);
          expect(splitSession.step().ok).toBe(true);
          expect(splitSession.computeStateHash()).toBe(continuous.computeStateHash());
        }

        const sync = log.pullSync('replica');
        if (sync?.kind === 'patch') {
          const applied = applySessionPatch(patchedReplica, sync.patch, { expectedSessionId: seed });
          expect(applied.ok).toBe(true);
        } else if (sync?.kind === 'checkpoint') {
          expect(patchedReplica.restoreCheckpoint(sync.checkpoint).ok).toBe(true);
        }
        log.ackConsumer('replica', patchedReplica.tick, patchedReplica.computeStateHash());

        expect(patchedReplica.computeStateHash()).toBe(continuous.computeStateHash());
      }

      expect(splitSession.tick).toBe(6);
    }
  });
});
