import { describe, it, expect, vi } from 'vitest';
import {
  World,
  System,
  Entity,
  FixedStepRunner,
  StatsComponent,
  TurnComponent,
  TurnSystem,
  compileSystemGraph,
  DeterministicTaskScheduler,
  RngStreamManager,
  createSimulationSession,
  canonicalizeJson,
  parseCanonicalJson,
  canonicalHash,
  type SystemSpec,
  type TurnSystemState,
} from '../src/index';

type BattleActions = {
  attack: { attackerId: number; targetId: number; baseDamage: number };
  schedule_poison: { targetId: number; damage: number; delayTicks: number };
  spawn_minion: { hp: number };
  despawn: { entityId: number };
  end_turn: { entityId: number };
};

class NoopSystem extends System {
  readonly query = [];
  log: string[] = [];
  constructor(private readonly name: string, private readonly sharedLog?: string[]) {
    super();
  }
  update(_entities: Entity[]): void {
    this.log.push(this.name);
    this.sharedLog?.push(this.name);
  }
}

describe('P0 / ADR 01 — Clock, Phase Graph, Input Sealing & v1.2 Fixes', () => {
  it('FixedStepRunner turn mode consumes exactly 1 turn per step (not stepMs)', () => {
    const world = new World({ seed: 42 });
    const runner = new FixedStepRunner(world, { stepMs: 16, mode: 'turn' });
    let firedAt = -1;
    world.scheduleTurns(3, () => {
      firedAt = runner.tick;
    });

    runner.step(1);
    expect(firedAt).toBe(-1);
    runner.step(1);
    expect(firedAt).toBe(-1);
    runner.step(1);
    expect(firedAt).toBe(3);
  });

  it('TimerScheduler allocates independent per-world task IDs without static leakage', () => {
    const w1 = new World({ seed: 1 });
    const w2 = new World({ seed: 1 });
    const t1 = w1.schedule(100, () => {});
    const t2 = w2.schedule(100, () => {});
    expect(t1.id).toBe(1);
    expect(t2.id).toBe(1);
  });

  it('compileSystemGraph sorts phases deterministically and rejects invalid graphs', () => {
    const specs: SystemSpec[] = [
      { id: 'sys_b', phase: 'resolve', requires: ['svc_rng'], after: [], reads: ['hp'], writes: [], state: 'stateless' },
      { id: 'sys_a', phase: 'resolve', requires: [], after: [], reads: ['hp'], writes: [], state: 'stateless' },
      { id: 'sys_c', phase: 'resolve', requires: [], after: ['sys_a', 'sys_b'], reads: ['hp'], writes: ['hp'], state: 'stateless' },
      { id: 'sys_d', phase: 'decision', requires: [], after: [], reads: [], writes: ['intent'], state: 'stateless' },
    ];

    const res = compileSystemGraph(specs, ['svc_rng']);
    expect(res.ok).toBe(true);
    if (res.ok) {
      // decision first, then resolve with UTF-16 tie-break (sys_a < sys_b) before sys_c
      expect(res.graph.orderIds).toEqual(['sys_d', 'sys_a', 'sys_b', 'sys_c']);
    }

    // Cycle detection
    const cyclic = compileSystemGraph([
      { id: 'a', phase: 'resolve', requires: [], after: ['b'], reads: [], writes: [], state: 'stateless' },
      { id: 'b', phase: 'resolve', requires: [], after: ['a'], reads: [], writes: [], state: 'stateless' },
    ]);
    expect(cyclic.ok).toBe(false);
    if (!cyclic.ok) {
      expect(cyclic.code).toBe('cycle');
      expect(cyclic.path.length).toBeGreaterThanOrEqual(3);
    }

    // Cross-phase reverse dependency
    const crossPhase = compileSystemGraph([
      { id: 'early', phase: 'decision', requires: [], after: ['late'], reads: [], writes: [], state: 'stateless' },
      { id: 'late', phase: 'resolve', requires: [], after: [], reads: [], writes: [], state: 'stateless' },
    ]);
    expect(crossPhase.ok).toBe(false);
    if (!crossPhase.ok) {
      expect(crossPhase.code).toBe('cross_phase_violation');
    }

    // Unordered read-write conflict in same phase
    const rwConflict = compileSystemGraph([
      { id: 'writer', phase: 'resolve', requires: [], after: [], reads: [], writes: ['stats'], state: 'stateless' },
      { id: 'reader', phase: 'resolve', requires: [], after: [], reads: ['stats'], writes: [], state: 'stateless' },
    ]);
    expect(rwConflict.ok).toBe(false);
    if (!rwConflict.ok) {
      expect(rwConflict.code).toBe('resource_conflict');
      expect(rwConflict.path).toContain('stats');
    }

    // Unordered write-write conflict in same phase
    const wwConflict = compileSystemGraph([
      { id: 'w1', phase: 'resolve', requires: [], after: [], reads: [], writes: ['pos'], state: 'stateless' },
      { id: 'w2', phase: 'resolve', requires: [], after: [], reads: [], writes: ['pos'], state: 'stateless' },
    ]);
    expect(wwConflict.ok).toBe(false);
    if (!wwConflict.ok) {
      expect(wwConflict.code).toBe('resource_conflict');
    }
  });

  it('SimulationSession enforces realtime vs turn clock contracts, remainder, clamping, and debugStep', () => {
    const turnSession = createSimulationSession({
      seed: 'turn-seed',
      clock: { mode: 'turn' },
    });

    const advRejected = turnSession.advance(16);
    expect(advRejected.ok).toBe(false);
    if (!advRejected.ok) {
      expect(advRejected.code).toBe('turn_mode_rejects_advance');
    }

    const delayUsRejected = turnSession.scheduleDelayUs(16_000, 'noop', null);
    expect(delayUsRejected.ok).toBe(false);
    if (!delayUsRejected.ok) {
      expect(delayUsRejected.code).toBe('turn_mode_rejects_delay_us');
    }

    // Realtime clock: stepUs = 16_000, maxStepsPerFrame = 2, maxFrameDeltaUs = 64_000
    const rtSession = createSimulationSession({
      seed: 'rt-seed',
      clock: { mode: 'realtime', stepUs: 16_000 },
      maxStepsPerFrame: 2,
      maxFrameDeltaUs: 64_000,
    });

    // 25ms -> 1 step (16ms), remainder 9_000us
    const r1 = rtSession.advance(25);
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.stepsExecuted).toBe(1);
      expect(r1.remainderUs).toBe(9_000);
      expect(r1.droppedSteps).toBe(0);
      expect(r1.clampedUs).toBe(0);
    }

    // 100ms -> clamped to 64_000us (clampedUs = 36_000), total 73_000us -> 2 steps executed (32_000us),
    // remaining 41_000us -> 2 droppedSteps (32_000us), remainderUs = 9_000us preserved!
    const r2 = rtSession.advance(100);
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.stepsExecuted).toBe(2);
      expect(r2.clampedUs).toBe(36_000);
      expect(r2.droppedSteps).toBe(2);
      expect(r2.remainderUs).toBe(9_000);
    }

    // Pause blocks step() and advance(), while debugStep() advances exactly 1 tick
    rtSession.setPaused(true);
    const pausedStep = rtSession.step(1);
    expect(pausedStep.ok).toBe(false);
    if (!pausedStep.ok) expect(pausedStep.code).toBe('session_paused');

    const dbg = rtSession.debugStep();
    expect(dbg.ok).toBe(true);
    expect(rtSession.tick).toBe(4);
  });

  it('seals inputs in canonical (tick, actor, seq) order and rejects late, duplicate, conflicting, and expired inputs', () => {
    const order: string[] = [];
    const session = createSimulationSession<{ ping: { tag: string } }>({
      seed: 100,
      clock: { mode: 'turn' },
      maxReceiptsPerActor: 2,
      maxFutureTicks: 10,
      commands: {
        ping: {
          handler: (payload, ctx) => {
            order.push(`${ctx.tick}:${ctx.actor}:${ctx.seq}:${payload.tag}`);
          },
        },
      },
    });

    // Submit out-of-order actors/seqs for tick 1
    expect(session.submit({ type: 'ping', actor: 'p2', seq: 1, tick: 1, payload: { tag: 'b' } }).ok).toBe(true);
    expect(session.submit({ type: 'ping', actor: 'p1', seq: 2, tick: 1, payload: { tag: 'a2' } }).ok).toBe(true);
    expect(session.submit({ type: 'ping', actor: 'p1', seq: 1, tick: 1, payload: { tag: 'a1' } }).ok).toBe(true);

    // Duplicate identical
    const dup = session.submit({ type: 'ping', actor: 'p1', seq: 1, tick: 1, payload: { tag: 'a1' } });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.code).toBe('duplicate_input');

    // Conflicting duplicate (same actor & seq, different payload)
    const conflict = session.submit({ type: 'ping', actor: 'p1', seq: 1, tick: 1, payload: { tag: 'tampered' } });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.code).toBe('conflicting_duplicate');

    // Future out of range
    const far = session.submit({ type: 'ping', actor: 'p1', seq: 3, tick: 25, payload: { tag: 'far' } });
    expect(far.ok).toBe(false);
    if (!far.ok) expect(far.code).toBe('future_tick_out_of_range');

    // Evict seq 1 from p1's window (maxReceiptsPerActor = 2)
    expect(session.submit({ type: 'ping', actor: 'p1', seq: 3, tick: 2, payload: { tag: 'a3' } }).ok).toBe(true);
    const expired = session.submit({ type: 'ping', actor: 'p1', seq: 1, tick: 2, payload: { tag: 'old' } });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.code).toBe('expired_sequence');

    session.step(1);
    expect(order).toEqual(['1:p1:1:a1', '1:p1:2:a2', '1:p2:1:b']);

    // Late input for tick 1 now rejected
    const late = session.submit({ type: 'ping', actor: 'p2', seq: 2, tick: 1, payload: { tag: 'late' } });
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.code).toBe('late_input');
  });

  it('DeterministicTaskScheduler runs zero-delay tasks on next tick and enforces maxTasksPerTick', () => {
    const scheduler = new DeterministicTaskScheduler({ maxTasksPerTick: 2 });
    const fired: string[] = [];
    scheduler.registerHandler('log', (args, task) => {
      fired.push(`${task.id}:${String(args)}`);
    });

    const t1 = scheduler.scheduleTicks(0, 0, 'log', 'zero-delay');
    expect(t1.ok).toBe(true);
    if (t1.ok) expect(t1.value.dueTick).toBe(1);

    // Tick 0 does not run task due at tick 1
    expect(scheduler.runDueTasks(0)).toEqual({ ok: true, executedCount: 0 });
    expect(scheduler.runDueTasks(1)).toEqual({ ok: true, executedCount: 1 });
    expect(fired).toEqual(['1:zero-delay']);

    // Exceed maxTasksPerTick
    scheduler.scheduleTicks(1, 1, 'log', 'a');
    scheduler.scheduleTicks(1, 1, 'log', 'b');
    scheduler.scheduleTicks(1, 1, 'log', 'c');
    const overflow = scheduler.runDueTasks(2);
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.code).toBe('task_limit_exceeded');
  });
});

describe('P0 / ADR 02 — Complete Checkpoint & Atomic Isolated Restore', () => {
  function createBattleSession(seed = 'battle-v13-seed') {
    const turnSystem = new TurnSystem();
    const trace: string[] = [];

    const session = createSimulationSession<BattleActions>({
      seed,
      clock: { mode: 'turn' },
      rngStreams: ['default', 'combat', 'ai'],
      systems: [
        {
          spec: {
            id: 'turn',
            phase: 'decision',
            requires: [],
            after: [],
            reads: ['turn'],
            writes: ['turn'],
            state: { codec: 'turn-v1' },
          },
          system: turnSystem,
          codec: {
            id: 'turn-v1',
            exportState: () => turnSystem.exportState() as unknown as Record<string, any>,
            importState: (st: TurnSystemState) => {
              const turnEntities = session.world.entities.filter((e) => e.has(TurnComponent));
              turnSystem.importState(st, turnEntities);
            },
          },
        },
        {
          spec: {
            id: 'ai_phase_marker',
            phase: 'resolve',
            requires: ['turn'],
            after: [],
            reads: ['stats'],
            writes: [],
            state: 'stateless',
          },
          system: new NoopSystem('ai_phase_marker'),
        },
      ],
      taskHandlers: {
        delayed_poison: (args, _task, ctx) => {
          const { targetId, damage } = args as { targetId: number; damage: number };
          const target = ctx.world.getEntity(targetId);
          const stats = target?.get(StatsComponent);
          if (stats && !stats.isDead) {
            const roll = ctx.rng('combat').nextInt(0, 3);
            const total = damage + roll;
            stats.hp = Math.max(0, stats.hp - total);
            trace.push(`t${ctx.tick}:poison:${targetId}:${total}:hp=${stats.hp}`);
          }
        },
      },
      commands: {
        attack: {
          handler: (payload, ctx) => {
            const target = ctx.world.getEntity(payload.targetId);
            const stats = target?.get(StatsComponent);
            if (!stats || stats.isDead) return;
            const bonus = ctx.rng('combat').nextInt(1, 6);
            const dmg = payload.baseDamage + bonus;
            stats.hp = Math.max(0, stats.hp - dmg);
            trace.push(`t${ctx.tick}:atk:${payload.attackerId}->${payload.targetId}:${dmg}:hp=${stats.hp}`);
          },
        },
        schedule_poison: {
          handler: (payload, ctx) => {
            ctx.scheduleTicks(payload.delayTicks, 'delayed_poison', {
              targetId: payload.targetId,
              damage: payload.damage,
            });
          },
        },
        spawn_minion: {
          handler: (payload, ctx) => {
            const minion = ctx.world.createEntity('minion');
            minion.add(new StatsComponent({ hp: payload.hp, maxHp: payload.hp, atk: 5, def: 1, speed: 5 }));
            trace.push(`t${ctx.tick}:spawn:${minion.id}`);
          },
        },
        despawn: {
          handler: (payload, ctx) => {
            ctx.world.removeEntity(payload.entityId);
            trace.push(`t${ctx.tick}:despawn:${payload.entityId}`);
          },
        },
        end_turn: {
          handler: (payload) => {
            turnSystem.endTurn(payload.entityId);
          },
        },
      },
    });

    // Seed initial combatants
    const hero = session.world.createEntity('hero');
    hero.add(new StatsComponent({ hp: 120, maxHp: 120, atk: 18, def: 5, speed: 15 }));
    hero.add(new TurnComponent({ maxAP: 3, initiative: 20 }));

    const boss = session.world.createEntity('boss');
    boss.add(new StatsComponent({ hp: 200, maxHp: 200, atk: 14, def: 4, speed: 10 }));
    boss.add(new TurnComponent({ maxAP: 2, initiative: 10 }));

    turnSystem.startRound([hero, boss]);

    // Queue a multi-tick script spanning delayed poison, future attacks, turn switch, spawn & despawn
    session.submit({
      type: 'schedule_poison',
      actor: 'p1',
      seq: 1,
      tick: 1,
      payload: { targetId: boss.id, damage: 10, delayTicks: 3 },
    });
    session.submit({
      type: 'attack',
      actor: 'p1',
      seq: 2,
      tick: 2,
      payload: { attackerId: hero.id, targetId: boss.id, baseDamage: 15 },
    });
    session.submit({
      type: 'end_turn',
      actor: 'p1',
      seq: 3,
      tick: 2,
      payload: { entityId: hero.id },
    });
    session.submit({
      type: 'spawn_minion',
      actor: 'ai',
      seq: 1,
      tick: 3,
      payload: { hp: 30 },
    });
    session.submit({
      type: 'despawn',
      actor: 'ai',
      seq: 2,
      tick: 5,
      payload: { entityId: 2 },
    });
    session.submit({
      type: 'attack',
      actor: 'ai',
      seq: 3,
      tick: 6,
      payload: { attackerId: boss.id, targetId: hero.id, baseDamage: 12 },
    });
    session.submit({
      type: 'spawn_minion',
      actor: 'p1',
      seq: 4,
      tick: 7,
      payload: { hp: 45 },
    });

    return { session, turnSystem, trace, heroId: hero.id, bossId: boss.id };
  }

  it('matches continuous execution across every single tick split (delayed damage, future inputs, turn cursor, IDs, RNG)', () => {
    const TOTAL_TICKS = 8;

    // 1. Continuous reference run
    const ref = createBattleSession();
    const refHashes: string[] = [ref.session.computeStateHash()];
    for (let t = 1; t <= TOTAL_TICKS; t++) {
      const res = ref.session.step(1);
      expect(res.ok).toBe(true);
      refHashes.push(ref.session.computeStateHash());
    }
    const refBossHp = ref.session.world.getEntity(ref.bossId)?.get(StatsComponent)?.hp;
    const refHeroHp = ref.session.world.getEntity(ref.heroId)?.get(StatsComponent)?.hp;
    const refTurnOwner = ref.turnSystem.currentEntityId;
    const refNextId = ref.session.world.nextEntityId;
    const refRng = ref.session.rng.exportState();

    // 2. Split, serialize, restore into a brand-new session, and resume at EVERY tick k = 1..TOTAL_TICKS-1
    for (let splitTick = 1; splitTick < TOTAL_TICKS; splitTick++) {
      const firstHalf = createBattleSession();
      firstHalf.session.step(splitTick);
      const serializedCheckpoint = JSON.stringify(firstHalf.session.captureCheckpoint());

      const resumed = createBattleSession();
      const restored = resumed.session.restoreCheckpoint(serializedCheckpoint);
      expect(restored.ok).toBe(true);
      expect(resumed.session.tick).toBe(splitTick);
      expect(resumed.session.computeStateHash()).toBe(refHashes[splitTick]);

      for (let t = splitTick + 1; t <= TOTAL_TICKS; t++) {
        const stepRes = resumed.session.step(1);
        expect(stepRes.ok).toBe(true);
        expect(resumed.session.computeStateHash()).toBe(refHashes[t]);
      }

      expect(resumed.session.world.getEntity(resumed.bossId)?.get(StatsComponent)?.hp).toBe(refBossHp);
      expect(resumed.session.world.getEntity(resumed.heroId)?.get(StatsComponent)?.hp).toBe(refHeroHp);
      expect(resumed.turnSystem.currentEntityId).toBe(refTurnOwner);
      expect(resumed.session.world.nextEntityId).toBe(refNextId);
      expect(resumed.session.rng.exportState()).toEqual(refRng);
    }
  });

  it('preserves existing world, state, and listeners untouched when restoreCheckpoint fails', () => {
    const { session } = createBattleSession();
    session.step(2);

    const listener = vi.fn();
    session.world.subscribe(listener);

    const beforeHash = session.computeStateHash();
    const beforeTick = session.tick;
    const beforeGen = session.generation;
    const cp = session.captureCheckpoint();

    // 1. Tampered stateHash
    const tamperedHash = { ...cp, stateHash: '0'.repeat(64) };
    const r1 = session.restoreCheckpoint(tamperedHash);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.code).toBe('hash_mismatch');

    // 2. Manifest mismatch
    const wrongManifest = { ...cp, manifestId: 'wrong-manifest' };
    const r2 = session.restoreCheckpoint(wrongManifest);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.code).toBe('manifest_mismatch');

    // 3. Forbidden prototype key in JSON string
    const protoPayload = '{"__proto__":{"polluted":true}}';
    const r3 = session.restoreCheckpoint(protoPayload);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.code).toBe('invalid_checkpoint');

    // 4. Clock mismatch
    const wrongClock = { ...cp, clock: { mode: 'realtime' as const, stepUs: 16_000 } };
    const r4 = session.restoreCheckpoint(wrongClock);
    expect(r4.ok).toBe(false);
    if (!r4.ok) expect(r4.code).toBe('clock_mismatch');

    // Verify existing session and listener were NEVER mutated
    expect(session.tick).toBe(beforeTick);
    expect(session.generation).toBe(beforeGen);
    expect(session.computeStateHash()).toBe(beforeHash);
    expect(listener).not.toHaveBeenCalled();

    // Listener still works normally on subsequent valid mutations
    session.world.createEntity('post_fail_check');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('RngStreamManager produces identical streams regardless of registration order and tracks usage counts', () => {
    const a = new RngStreamManager('same-seed', ['combat', 'loot']);
    const b = new RngStreamManager('same-seed', ['loot', 'combat']);

    expect(a.stream('combat').nextUint32()).toBe(b.stream('combat').nextUint32());
    expect(a.stream('loot').nextUint32()).toBe(b.stream('loot').nextUint32());
    expect(a.getUsageCounts()).toEqual({ combat: 1, loot: 1 });
  });

  it('CanonicalCodec normalizes -0, sorts keys, and rejects non-finite numbers and circular refs', () => {
    const norm = canonicalizeJson({ b: -0, a: 1 });
    expect(norm.ok).toBe(true);
    if (norm.ok) {
      expect(JSON.stringify(norm.value)).toBe('{"a":1,"b":0}');
      expect(Object.is((norm.value as any).b, 0)).toBe(true);
    }

    const h1 = canonicalHash({ z: 1, a: 2 });
    const h2 = canonicalHash({ a: 2, z: 1 });
    expect(h1.ok && h2.ok && h1.value === h2.value).toBe(true);

    expect(canonicalizeJson({ bad: Number.NaN }).ok).toBe(false);
    expect(canonicalizeJson({ bad: undefined }).ok).toBe(false);

    const circular: any = { x: 1 };
    circular.self = circular;
    const circRes = canonicalizeJson(circular);
    expect(circRes.ok).toBe(false);
    if (!circRes.ok) expect(circRes.code).toBe('circular_reference');

    const forbidden = parseCanonicalJson('{"constructor":{"x":1}}');
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.code).toBe('forbidden_key');
  });
});
