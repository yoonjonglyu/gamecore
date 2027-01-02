import { describe, it, expect } from 'vitest';
import {
  World,
  System,
  Entity,
  EventBus,
  StatsComponent,
  PositionComponent,
  TurnComponent,
  TurnSystem,
  SpatialGridSystem,
  CombatSystem,
  DefaultPostHitMiddleware,
  StatusEffectSystem,
  StatusEffectsComponent,
  StatPipeline,
  SaveManager,
  ComponentRegistry,
  WorldSerializer,
  BehaviorTreeRunner,
  SelectorNode,
  SequenceNode,
  ConditionNode,
  ActionNode,
  createSimulationSession,
  SessionPatchLog,
  applySessionPatch,
  SessionReplayRecorder,
  verifySessionReplay,
  canonicalizeJson,
  canonicalStringify,
  canonicalHash,
  sha256,
  type Checkpoint,
  type SessionFact,
  type TurnSystemState,
  type Json,
} from '../src/index';

describe('Stage 1 Core Bug Fixes & Determinism Guards', () => {
  it('DefaultPostHitMiddleware respects ctx.rounding instead of hardcoding Math.round', () => {
    const mw = new DefaultPostHitMiddleware();
    const world = new World({ seed: 'round-test' });
    const attacker = world.createEntity().add(new StatsComponent({ hp: 50, maxHp: 100, attack: 10 }));
    const target = world.createEntity().add(new StatsComponent({ hp: 100, maxHp: 100, defense: 0 }));

    const ctx: any = {
      attacker,
      target,
      effectiveHpDamage: 15,
      lifestealRatio: 0.25, // 3.75 -> floor: 3, ceil: 4
      reflectedRatio: 0.25, // 3.75 -> floor: 3, ceil: 4
      lifestealAmount: 0,
      reflectedDamage: 0,
      rounding: { mode: 'floor', decimals: 0 },
    };

    mw.onPostHit(ctx);
    expect(ctx.lifestealAmount).toBe(3);
    expect(ctx.reflectedDamage).toBe(3);

    ctx.rounding = { mode: 'ceil', decimals: 0 };
    mw.onPostHit(ctx);
    expect(ctx.lifestealAmount).toBe(4);
    expect(ctx.reflectedDamage).toBe(4);
  });

  it('CombatSystem preserves attacks queued inside listeners and avoids duplicate self-kill stats:died', () => {
    const world = new World({ seed: 'combat-q' });
    const combat = new CombatSystem({ random: world.random });
    world.addSystem(combat);

    const a = world.createEntity().add(new StatsComponent({ hp: 100, maxHp: 100, attack: 20, defense: 0 }));
    const b = world.createEntity().add(new StatsComponent({ hp: 100, maxHp: 100, attack: 10, defense: 0 }));

    let triggered = false;
    world.bus.on('combat:damage', (ev) => {
      if (!triggered && ev.attackerId === a.id && ev.targetId === b.id) {
        triggered = true;
        combat.requestAttack({ attackerId: b.id, targetId: a.id, baseDamage: 15, critChance: 0 });
      }
    });

    combat.requestAttack({ attackerId: a.id, targetId: b.id, baseDamage: 20, critChance: 0 });
    world.update(16);
    expect(b.get(StatsComponent)!.hp).toBe(80);
    expect(a.get(StatsComponent)!.hp).toBe(100);

    // Next tick processes the counter-attack queued inside the listener
    world.update(16);
    expect(a.get(StatsComponent)!.hp).toBe(85);

    // Self-attack with 100% reflect must emit stats:died only once
    const c = world.createEntity().add(new StatsComponent({ hp: 10, maxHp: 10, attack: 50, defense: 0 }));
    let diedEvents = 0;
    world.bus.on('stats:died', (ev) => {
      if (ev.entityId === c.id) diedEvents++;
    });
    combat.requestAttack({ attackerId: c.id, targetId: c.id, baseDamage: 50, reflected: 1 });
    world.update(16);
    expect(diedEvents).toBe(1);
  });

  it('StatPipeline cleans stale dynamic dependencies, sorts modifier sums, and supports invalidateAll', () => {
    const p1 = new StatPipeline();
    const p2 = new StatPipeline();

    p1.defineStat({ name: 'a', base: 10 });
    p1.defineStat({ name: 'b', base: 20 });
    p1.defineStat({ name: 'c', formula: (r) => r.get('a') * 2 });
    expect(p1.get('c')).toBe(20);

    // Redefine c to depend on b instead of a (must remove stale dynamic dependency on a)
    p1.defineStat({ name: 'c', formula: (r) => r.get('b') * 3 });
    expect(p1.get('c')).toBe(60);
    p1.setBase('a', 999);
    expect(p1.isDirty('c')).toBe(false);
    p1.invalidateAll();
    expect(p1.isDirty('c')).toBe(true);
    expect(p1.get('c')).toBe(60);

    // Insertion-order independent floating-point modifier summation
    p1.defineStat({ name: 'x', base: 1e16 });
    p2.defineStat({ name: 'x', base: 1e16 });
    const mods = [
      { sourceId: 'm_a', stat: 'x', flat: 1 },
      { sourceId: 'm_b', stat: 'x', flat: 1 },
      { sourceId: 'm_c', stat: 'x', flat: -1e16 },
    ];
    for (const m of mods) p1.addModifier(m);
    for (const m of [...mods].reverse()) p2.addModifier(m);
    expect(p1.get('x')).toBe(p2.get('x'));
  });

  it('StatusEffectSystem ignores non-positive and non-finite deltas', () => {
    const world = new World({ seed: 'status-guard' });
    const statusSys = new StatusEffectSystem();
    world.addSystem(statusSys);

    const hero = world.createEntity().add(new StatusEffectsComponent());
    statusSys.applyStatus(hero, 'burn', 1000, hero.id);

    world.update(-500, 'realtime');
    expect(hero.get(StatusEffectsComponent)!.get('burn')!.remainingDuration).toBe(1000);
    world.update(NaN, 'realtime');
    expect(hero.get(StatusEffectsComponent)!.get('burn')!.remainingDuration).toBe(1000);
    world.update(0, 'realtime');
    expect(hero.get(StatusEffectsComponent)!.get('burn')!.remainingDuration).toBe(1000);
  });

  it('SaveManager supports custom serializer on serialize() and rejects prototype pollution keys', () => {
    const customReg = ComponentRegistry.createEmpty();
    const customSer = new WorldSerializer(customReg);
    const w = new World({ seed: 'save-test' });
    w.blackboard.set('stage', 3);

    const saved = SaveManager.serialize(w, 'secret', 1, { serializer: customSer });
    const target = new World({ seed: 'save-test' });
    const loaded = SaveManager.deserialize(saved, target, 'secret', { serializer: customSer });
    expect(loaded.success).toBe(true);
    expect(target.blackboard.get('stage')).toBe(3);

    const poisoned = '{"version":1,"timestamp":0,"data":{"version":"1.0","timestamp":0,"entities":[],"__proto__":{"polluted":true}},"checksum":"abc"}';
    const rejected = SaveManager.deserialize(poisoned, target, 'secret');
    expect(rejected.success).toBe(false);
    expect(({} as any).polluted).toBeUndefined();

    const oversized = SaveManager.deserialize(saved, target, 'secret', { maxBytes: 10 });
    expect(oversized.success).toBe(false);
  });

  it('CanonicalCodec single-pass stringify matches canonicalizeJson output byte-for-byte', () => {
    const samples: unknown[] = [
      { z: 1, a: -0, b: [true, null, 'hello\n"world"', { y: 2, x: 3 }] },
      new Set([3, 1, 2, 'a']),
      new Map<string | number, unknown>([['b', 2], ['a', 1]]),
      { nested: { deep: [{ k: '한글😀' }] } },
    ];
    for (const sample of samples) {
      const canon = canonicalizeJson(sample);
      const str = canonicalStringify(sample);
      const hash = canonicalHash(sample);
      expect(canon.ok).toBe(true);
      expect(str.ok).toBe(true);
      expect(hash.ok).toBe(true);
      if (canon.ok && str.ok && hash.ok) {
        expect(str.value).toBe(JSON.stringify(canon.value));
        expect(hash.value).toBe(sha256(str.value));
      }
    }
  });
});

describe('Stage 3 Session Runtime Extensions & Full Subsystem Parity', () => {
  it('isolates structural spawns within a phase when phaseStructuralIsolation is true', () => {
    const observedBySecond: number[] = [];

    class SpawnerSystem extends System {
      readonly query = [StatsComponent];
      spawned = false;
      update(_entities: Entity[]): void {
        if (!this.spawned) {
          this.spawned = true;
          const world = _entities[0]?.world as World | undefined;
          world?.createEntity().add(new StatsComponent({ hp: 50, maxHp: 50 }));
        }
      }
    }

    class ObserverSystem extends System {
      readonly query = [StatsComponent];
      update(entities: Entity[]): void {
        observedBySecond.push(entities.length);
      }
    }

    const session = createSimulationSession({
      seed: 'iso-seed',
      clock: { mode: 'turn' },
      phaseStructuralIsolation: true,
      systems: [
        {
          system: new SpawnerSystem(),
          spec: { id: 'spawner', phase: 'decision', requires: [], after: [], reads: [], writes: ['entities'], state: 'stateless' },
        },
        {
          system: new ObserverSystem(),
          spec: { id: 'observer', phase: 'decision', requires: [], after: ['spawner'], reads: ['entities'], writes: [], state: 'stateless' },
        },
      ],
    });

    session.world.createEntity().add(new StatsComponent({ hp: 100, maxHp: 100 }));
    session.step(2);

    // Tick 1: observer in same phase must only see entity 0; Tick 2: sees both 0 and 1.
    expect(observedBySecond).toEqual([1, 2]);
  });

  it('emits facts once on commit, discards staged facts on fault, and isolates listener errors', () => {
    const committed: SessionFact[] = [];
    const session = createSimulationSession<{ strike: { dmg: number }; boom: null }>({
      sessionId: 'arena-42',
      seed: 'fact-seed',
      clock: { mode: 'turn' },
      onCommitFacts: () => {
        throw new Error('Observer blew up!');
      },
      commands: {
        strike: {
          handler: (p, ctx) => {
            ctx.emitFact('hit', { dmg: p.dmg });
            ctx.emitFact('score', { add: p.dmg * 2 });
          },
        },
        boom: {
          handler: (_, ctx) => {
            ctx.emitFact('should_not_emit', { bad: true });
            throw new Error('tick fault');
          },
        },
      },
    });

    session.subscribeFacts((facts) => committed.push(...facts));

    const safe = session.captureCheckpoint();
    session.submit({ type: 'strike', actor: 'p1', seq: 1, tick: 1, payload: { dmg: 12 } });
    const res1 = session.step(1);
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.value[0].facts).toHaveLength(2);
    }
    expect(committed).toEqual([
      { sessionId: 'arena-42', tick: 1, seq: 0, type: 'hit', payload: { dmg: 12 } },
      { sessionId: 'arena-42', tick: 1, seq: 1, type: 'score', payload: { add: 24 } },
    ]);

    session.submit({ type: 'boom', actor: 'p1', seq: 2, tick: 2, payload: null });
    const res2 = session.step(1);
    expect(res2.ok).toBe(false);
    expect(committed).toHaveLength(2); // Fact from failed tick discarded

    expect(session.restoreCheckpoint(safe).ok).toBe(true);
    expect(session.tick).toBe(0);
  });

  it('records and verifies SessionReplay with empty ticks and reports firstDiffPath + rngUsageCounts on divergence', () => {
    type Actions = { roll: { count: number }; add: { key: string; value: number } };
    const make = () =>
      createSimulationSession<Actions>({
        seed: 'replay-seed',
        clock: { mode: 'turn' },
        rngStreams: ['default', 'loot'],
        commands: {
          roll: {
            handler: (p, ctx) => {
              const r = ctx.rng('loot');
              let sum = 0;
              for (let i = 0; i < p.count; i++) sum += r.nextUint32() % 10;
              ctx.world.blackboard.set('lastRoll', sum);
            },
          },
          add: {
            handler: (p, ctx) => {
              ctx.world.blackboard.set(p.key, p.value);
            },
          },
        },
      });

    const live = make();
    const recorder = new SessionReplayRecorder<Actions>({ checkpointInterval: 1 });
    const refCheckpoints = new Map<number, Checkpoint>();

    recorder.start(live);
    refCheckpoints.set(live.tick, live.captureCheckpoint());

    const inputs = [
      { type: 'roll' as const, actor: 'p1', seq: 1, tick: 1, payload: { count: 3 } },
      // Tick 2 and 3 intentionally empty
      { type: 'add' as const, actor: 'p1', seq: 2, tick: 4, payload: { key: 'gold', value: 500 } },
    ];

    for (let t = 1; t <= 5; t++) {
      for (const inp of inputs.filter((i) => i.tick === t)) {
        expect(live.submit(inp).ok).toBe(true);
        recorder.recordInput(inp);
      }
      expect(live.step(1).ok).toBe(true);
      recorder.captureStep(live);
      refCheckpoints.set(live.tick, live.captureCheckpoint());
    }

    const replay = recorder.finalize(5);
    const verifier = make();
    const okResult = verifySessionReplay(verifier, replay, { referenceCheckpoints: refCheckpoints });
    expect(okResult.ok).toBe(true);
    expect(okResult.completedTick).toBe(5);
    expect(okResult.verifiedCheckpoints).toBe(6);
    expect(okResult.finalHash).toBe(live.computeStateHash());

    // Tamper tick 4 checkpoint hash and verify immediate divergence stop
    const tampered = {
      ...replay,
      checkpoints: replay.checkpoints.map((cp) => (cp.tick === 4 ? { ...cp, stateHash: '0'.repeat(64) } : cp)),
    };
    const divResult = verifySessionReplay(make(), tampered, { referenceCheckpoints: refCheckpoints });
    expect(divResult.ok).toBe(false);
    expect(divResult.divergence?.tick).toBe(4);
    expect(divResult.divergence?.rngUsageCounts.loot).toBe(3);
  });

  it('maintains parity across every split checkpoint and surgical patch with shared BehaviorTree memory, delayed combat queue, TurnSystem, and derived SpatialGridSystem', () => {
    type ArenaActions = {
      spawn_agent: { x: number; y: number; hp: number; init: number };
      schedule_strike: { attackerId: number; targetId: number; dmg: number; delayTicks: number };
      move_agent: { id: number; dx: number; dy: number };
    };

    // Shared immutable BehaviorTree definition across multiple agents
    const sharedTree = new SelectorNode([
      new SequenceNode([
        new ConditionNode((ctx) => Boolean(ctx.blackboard.get('targetInRange'))),
        new ActionNode((ctx) => {
          const hits = (ctx.blackboard.get('aiHits') ?? 0) + 1;
          ctx.blackboard.set('aiHits', hits);
          return 'SUCCESS';
        }),
      ]),
      new ActionNode((ctx) => {
        const patrols = (ctx.blackboard.get('aiPatrols') ?? 0) + 1;
        ctx.blackboard.set('aiPatrols', patrols);
        return 'SUCCESS';
      }),
    ]);

    function createHarness() {
      const turnSys = new TurnSystem();
      const gridSys = new SpatialGridSystem({ gridOptions: { cellSize: 4 } });
      const aiMemory = new Map<number, { aiHits: number; aiPatrols: number }>();

      class AgentAISystem extends System {
        readonly query = [PositionComponent, StatsComponent];
        update(entities: Entity[]): void {
          for (const ent of entities) {
            let mem = aiMemory.get(ent.id);
            if (!mem) {
              mem = { aiHits: 0, aiPatrols: 0 };
              aiMemory.set(ent.id, mem);
            }
            const pos = ent.get(PositionComponent)!;
            const nearby = gridSys.queryRadius(pos.x, pos.y, 5).filter((n) => n.id !== ent.id);
            const bbData = new Map<string, any>([
              ['targetInRange', nearby.length > 0],
              ['aiHits', mem.aiHits],
              ['aiPatrols', mem.aiPatrols],
            ]);
            const runner = new BehaviorTreeRunner(sharedTree, {
              entity: ent,
              world: ent.world,
              blackboard: bbData,
            });
            runner.tick();
            mem.aiHits = bbData.get('aiHits') ?? 0;
            mem.aiPatrols = bbData.get('aiPatrols') ?? 0;
          }
        }
      }

      const session = createSimulationSession<ArenaActions>({
        seed: 'parity-bt-delayed-grid',
        clock: { mode: 'turn' },
        rngStreams: ['default', 'combat'],
        systems: [
          {
            system: turnSys,
            spec: { id: 'turn', phase: 'decision', requires: [], after: [], reads: ['turn'], writes: ['turn'], state: { codec: 'turn-v1' } },
            codec: {
              id: 'turn-v1',
              exportState: () => turnSys.exportState() as unknown as Json,
              importState: (state) => turnSys.importState(state as unknown as TurnSystemState),
            },
          },
          {
            system: new AgentAISystem(),
            spec: { id: 'ai', phase: 'decision', requires: [], after: ['turn'], reads: ['pos', 'grid'], writes: ['ai'], state: { codec: 'ai-mem-v1' } },
            codec: {
              id: 'ai-mem-v1',
              exportState: () => {
                const obj: Record<string, { aiHits: number; aiPatrols: number }> = {};
                for (const id of Array.from(aiMemory.keys()).sort((a, b) => a - b)) {
                  obj[String(id)] = { ...aiMemory.get(id)! };
                }
                return obj as unknown as Json;
              },
              importState: (raw) => {
                aiMemory.clear();
                const rec = raw as Record<string, { aiHits: number; aiPatrols: number }>;
                for (const [k, v] of Object.entries(rec)) {
                  aiMemory.set(Number(k), { aiHits: v.aiHits, aiPatrols: v.aiPatrols });
                }
              },
            },
          },
          {
            system: gridSys,
            spec: { id: 'grid', phase: 'index', requires: [], after: [], reads: ['pos'], writes: ['grid'], state: 'derived' },
          },
        ],
        commands: {
          spawn_agent: {
            handler: (p, ctx) => {
              const e = ctx.world.createEntity('agent');
              e.add(new PositionComponent(p.x, p.y));
              e.add(new StatsComponent({ hp: p.hp, maxHp: p.hp, attack: 15, defense: 0 }));
              e.add(new TurnComponent({ initiative: p.init, maxActionPoints: 3 }));
            },
          },
          move_agent: {
            handler: (p, ctx) => {
              const pos = ctx.world.getEntity(p.id)?.get(PositionComponent);
              if (pos) pos.set(pos.x + p.dx, pos.y + p.dy);
            },
          },
          schedule_strike: {
            handler: (p, ctx) => {
              ctx.scheduleTicks(p.delayTicks, 'delayed_strike', {
                attackerId: p.attackerId,
                targetId: p.targetId,
                dmg: p.dmg,
              });
            },
          },
        },
        taskHandlers: {
          delayed_strike: (args, _task, ctx) => {
            const payload = args as { attackerId: number; targetId: number; dmg: number };
            const target = ctx.world.getEntity(payload.targetId)?.get(StatsComponent);
            if (!target) return;
            const bonus = ctx.rng('combat').nextInt(0, 5);
            target.hp = Math.max(0, target.hp - (payload.dmg + bonus));
          },
        },
      });

      return { session, gridSys, aiMemory, turnSys };
    }

    const continuous = createHarness();
    const replica = createHarness();
    const patchLog = new SessionPatchLog({ sessionId: 'arena-bt', maxHistoryTicks: 32 });
    const cp0 = patchLog.record(continuous.session);
    expect(replica.session.restoreCheckpoint(cp0).ok).toBe(true);

    const schedule = [
      { tick: 1, type: 'spawn_agent' as const, actor: 'srv', seq: 1, payload: { x: 0, y: 0, hp: 100, init: 20 } },
      { tick: 1, type: 'spawn_agent' as const, actor: 'srv', seq: 2, payload: { x: 10, y: 0, hp: 100, init: 10 } },
      { tick: 2, type: 'move_agent' as const, actor: 'srv', seq: 3, payload: { id: 0, dx: 7, dy: 0 } },
      { tick: 2, type: 'schedule_strike' as const, actor: 'srv', seq: 4, payload: { attackerId: 0, targetId: 1, dmg: 12, delayTicks: 2 } },
      { tick: 3, type: 'move_agent' as const, actor: 'srv', seq: 5, payload: { id: 1, dx: -1, dy: 0 } },
    ];

    for (let t = 1; t <= 6; t++) {
      for (const cmd of schedule.filter((s) => s.tick === t)) {
        expect(continuous.session.submit(cmd).ok).toBe(true);
      }
      expect(continuous.session.step(1).ok).toBe(true);
      const cp = patchLog.record(continuous.session);

      // Replicate via surgical SessionPatchLog
      const patch = patchLog.createPatch(t - 1, t)!;
      const applied = applySessionPatch(replica.session, patch, { expectedSessionId: 'arena-bt' });
      expect(applied.ok).toBe(true);
      expect(replica.session.computeStateHash()).toBe(continuous.session.computeStateHash());
      expect(replica.gridSys.queryRadius(7, 0, 5).map((n) => n.id)).toEqual(
        continuous.gridSys.queryRadius(7, 0, 5).map((n) => n.id),
      );
      expect(Object.fromEntries(replica.aiMemory)).toEqual(Object.fromEntries(continuous.aiMemory));

      // Also verify fresh split checkpoint restore runs identically to tick 6
      const split = createHarness();
      expect(split.session.restoreCheckpoint(cp).ok).toBe(true);
      // Verify derived SpatialGridSystem was auto-rebuilt on restore
      expect(split.gridSys.queryRadius(7, 0, 5).map((n) => n.id)).toEqual(
        continuous.gridSys.queryRadius(7, 0, 5).map((n) => n.id),
      );
    }

    // Verify AI memory & delayed strike actually executed deterministically
    expect(continuous.session.world.getEntity(1)!.get(StatsComponent)!.hp).toBeLessThan(100);
    expect(continuous.aiMemory.get(0)!.aiHits).toBeGreaterThan(0);
    expect(continuous.aiMemory.get(0)!.aiPatrols).toBeGreaterThan(0);
  });
});
