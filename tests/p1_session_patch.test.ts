import { describe, it, expect } from 'vitest';
import {
  StatsComponent,
  PositionComponent,
  createSimulationSession,
  SessionPatchLog,
  applySessionPatch,
  type SessionPatch,
} from '../src/index';

type PatchActions = {
  spawn: { hp: number; x: number; y: number; tag?: string };
  damage: { id: number; amount: number };
  move: { id: number; x: number; y: number };
  retag: { id: number; add?: string; remove?: string };
  remove: { id: number };
  board_set: { key: string; value: string | number | boolean };
  board_del: { key: string };
  roll_rng: { stream: string; count: number };
};

function makeSession(seed = 'patch-seed-1') {
  return createSimulationSession<PatchActions>({
    seed,
    clock: { mode: 'turn' },
    rngStreams: ['default', 'combat'],
    commands: {
      spawn: {
        handler: (p, ctx) => {
          const ent = ctx.world.createEntity(...(p.tag ? [p.tag] : []));
          ent.add(new StatsComponent({ hp: p.hp, maxHp: p.hp, atk: 10, def: 2, speed: 10 }));
          ent.add(new PositionComponent(p.x, p.y));
        },
      },
      damage: {
        handler: (p, ctx) => {
          const stats = ctx.world.getEntity(p.id)?.get(StatsComponent);
          if (stats) stats.hp = Math.max(0, stats.hp - p.amount);
        },
      },
      move: {
        handler: (p, ctx) => {
          const pos = ctx.world.getEntity(p.id)?.get(PositionComponent);
          if (pos) {
            pos.x = p.x;
            pos.y = p.y;
          }
        },
      },
      retag: {
        handler: (p, ctx) => {
          const ent = ctx.world.getEntity(p.id);
          if (!ent) return;
          if (p.add) ent.addTag(p.add);
          if (p.remove) ent.removeTag(p.remove);
        },
      },
      remove: {
        handler: (p, ctx) => {
          ctx.world.removeEntity(p.id);
        },
      },
      board_set: {
        handler: (p, ctx) => {
          ctx.world.blackboard.set(p.key, p.value);
        },
      },
      board_del: {
        handler: (p, ctx) => {
          ctx.world.blackboard.delete(p.key);
        },
      },
      roll_rng: {
        handler: (p, ctx) => {
          const r = ctx.rng(p.stream);
          for (let i = 0; i < p.count; i++) r.nextUint32();
        },
      },
    },
  });
}

describe('P1 / ADR 03 — SessionPatchLog & Patch Convergence', () => {
  it('converges across spawn, mutate, tags, blackboard, remove, and RNG-only deltas', () => {
    const server = makeSession('sync-seed');
    const client = makeSession('sync-seed');
    const log = new SessionPatchLog({ sessionId: 'room-1', maxHistoryTicks: 16 });

    // Tick 0 initial sync
    const cp0 = log.record(server);
    client.restoreCheckpoint(cp0);
    log.ackConsumer('c1', client.tick, client.computeStateHash());

    // Tick 1: spawn two entities + blackboard
    server.submit({ type: 'spawn', actor: 'srv', seq: 1, tick: 1, payload: { hp: 100, x: 1, y: 2, tag: 'hero' } });
    server.submit({ type: 'spawn', actor: 'srv', seq: 2, tick: 1, payload: { hp: 50, x: 5, y: 5, tag: 'mob' } });
    server.submit({ type: 'board_set', actor: 'srv', seq: 3, tick: 1, payload: { key: 'phase', value: 'combat' } });
    server.step(1);
    log.record(server);

    const sync1 = log.pullSync('c1');
    expect(sync1?.kind).toBe('patch');
    if (sync1?.kind === 'patch') {
      const res = applySessionPatch(client, sync1.patch, { expectedSessionId: 'room-1' });
      expect(res.ok).toBe(true);
      expect(client.computeStateHash()).toBe(server.computeStateHash());
      log.ackConsumer('c1', client.tick, client.computeStateHash());
    }

    // Tick 2: mutate, retag, delete blackboard, remove entity
    server.submit({ type: 'damage', actor: 'srv', seq: 4, tick: 2, payload: { id: 0, amount: 25 } });
    server.submit({ type: 'retag', actor: 'srv', seq: 5, tick: 2, payload: { id: 0, add: 'injured' } });
    server.submit({ type: 'remove', actor: 'srv', seq: 6, tick: 2, payload: { id: 1 } });
    server.submit({ type: 'board_del', actor: 'srv', seq: 7, tick: 2, payload: { key: 'phase' } });
    server.step(1);
    log.record(server);

    const sync2 = log.pullSync('c1');
    expect(sync2?.kind).toBe('patch');
    if (sync2?.kind === 'patch') {
      const res = applySessionPatch(client, sync2.patch, { expectedSessionId: 'room-1' });
      expect(res.ok).toBe(true);
      expect(client.computeStateHash()).toBe(server.computeStateHash());
      log.ackConsumer('c1', client.tick, client.computeStateHash());
    }

    // Tick 3: RNG-only mutation (zero world ops, only tail.rng changes)
    server.submit({ type: 'roll_rng', actor: 'srv', seq: 8, tick: 3, payload: { stream: 'combat', count: 5 } });
    server.step(1);
    log.record(server);

    const sync3 = log.pullSync('c1');
    expect(sync3?.kind).toBe('patch');
    if (sync3?.kind === 'patch') {
      expect(sync3.patch.ops.length).toBe(0);
      const res = applySessionPatch(client, sync3.patch, { expectedSessionId: 'room-1' });
      expect(res.ok).toBe(true);
      expect(client.computeStateHash()).toBe(server.computeStateHash());
      expect(client.rng.exportState()).toEqual(server.rng.exportState());

      // Re-applying identical patch is idempotent (already_at_target)
      const dup = applySessionPatch(client, sync3.patch, { expectedSessionId: 'room-1' });
      expect(dup).toEqual({
        ok: true,
        status: 'already_at_target',
        tick: 3,
        hash: server.computeStateHash(),
      });
    }
  });

  it('coalesces repeated writes and omits reverted writes across multi-tick patches', () => {
    const server = makeSession('coalesce-seed');
    const log = new SessionPatchLog({ sessionId: 'room-2' });
    log.record(server);

    server.submit({ type: 'spawn', actor: 'srv', seq: 1, tick: 1, payload: { hp: 100, x: 0, y: 0 } });
    server.step(1);
    log.record(server);

    // Move away on tick 2, move right back to (0,0) on tick 3 -> reverted position omitted!
    server.submit({ type: 'move', actor: 'srv', seq: 2, tick: 2, payload: { id: 0, x: 10, y: 20 } });
    server.step(1);
    log.record(server);

    server.submit({ type: 'move', actor: 'srv', seq: 3, tick: 3, payload: { id: 0, x: 0, y: 0 } });
    server.step(1);
    log.record(server);

    const patch1to3 = log.createPatch(1, 3);
    expect(patch1to3).toBeDefined();
    expect(patch1to3!.ops).toEqual([]);
  });

  it('rejects out-of-order, missing-target, and tampered patches without mutating state', () => {
    const server = makeSession('guard-seed');
    const client = makeSession('guard-seed');
    const log = new SessionPatchLog({ sessionId: 'room-3' });

    const cp0 = log.record(server);
    client.restoreCheckpoint(cp0);
    const beforeHash = client.computeStateHash();

    server.submit({ type: 'spawn', actor: 'srv', seq: 1, tick: 1, payload: { hp: 80, x: 1, y: 1 } });
    server.step(1);
    log.record(server);

    const p0to1 = log.createPatch(0, 1)!;

    // Tampered hash
    const badHash: SessionPatch = { ...p0to1, hash: 'f'.repeat(64) };
    const rBad = applySessionPatch(client, badHash);
    expect(rBad.ok).toBe(false);
    if (!rBad.ok) {
      expect(rBad.code).toBe('hash_mismatch');
      expect(rBad.needsCheckpoint).toBe(true);
    }
    expect(client.computeStateHash()).toBe(beforeHash);

    // Missing target put op (must not fabricate entity 99)
    const missingTarget: SessionPatch = {
      ...p0to1,
      ops: [{ op: 'put', key: '99:Position', value: { x: 1, y: 2, z: 0 } }],
    };
    const rMissing = applySessionPatch(client, missingTarget);
    expect(rMissing.ok).toBe(false);
    if (!rMissing.ok) {
      expect(rMissing.code).toBe('missing_target');
      expect(rMissing.needsCheckpoint).toBe(true);
    }
    expect(client.world.getEntity(99)).toBeUndefined();

    // Apply valid patch to tick 1, then reject out-of-order tick 0 patch
    expect(applySessionPatch(client, p0to1).ok).toBe(true);
    const pastPatch: SessionPatch = { ...p0to1, tick: 0 };
    const rPast = applySessionPatch(client, pastPatch);
    expect(rPast.ok).toBe(false);
    if (!rPast.ok) expect(rPast.code).toBe('out_of_order_patch');
  });

  it('falls back to full checkpoint when consumer cursor expires from history window', () => {
    const server = makeSession('expire-seed');
    const client = makeSession('expire-seed');
    const log = new SessionPatchLog({ sessionId: 'room-4', maxHistoryTicks: 2 });

    const cp0 = log.record(server);
    client.restoreCheckpoint(cp0);
    log.ackConsumer('c1', 0, cp0.stateHash);

    // Advance 3 ticks so tick 0 is evicted from maxHistoryTicks=2 window
    for (let t = 1; t <= 3; t++) {
      server.submit({ type: 'board_set', actor: 'srv', seq: t, tick: t, payload: { key: 'k', value: t } });
      server.step(1);
      log.record(server);
    }

    const sync = log.pullSync('c1');
    expect(sync?.kind).toBe('checkpoint');
    if (sync?.kind === 'checkpoint') {
      expect(sync.reason).toBe('cursor_expired');
      const restored = client.restoreCheckpoint(sync.checkpoint);
      expect(restored.ok).toBe(true);
      expect(client.computeStateHash()).toBe(server.computeStateHash());
    }
  });
});
