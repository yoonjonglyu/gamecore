import { describe, it, expect } from 'vitest';
import {
  World,
  StatsComponent,
  PositionComponent,
  TurnComponent,
  TurnSystem,
  CombatSystem,
  SkillSystem,
  MovementSystem,
  BehaviorTreeMemory,
  BehaviorTreeRunner,
  RepeatNode,
  ActionNode,
  DialogueSession,
  GachaEngine,
  SeededRandom,
  WorldDiffer,
  createSimulationSession,
  createStateCodec,
  SessionPatchLog,
  SessionReconciler,
  applySessionPatch,
  type SessionFact,
  type DialogueTreeData,
} from '../src/index';

describe('v1.4.0 — SessionReconciler (Prediction, Fast-Path, Rollback, Confirmed Facts)', () => {
  type Actions = {
    strike: { targetId: number; dmg: number };
    heal: { targetId: number; amount: number };
  };

  function makeSession(seed = 'recon-seed', incrementalHashing = false) {
    return createSimulationSession<Actions>({
      seed,
      clock: { mode: 'turn' },
      incrementalHashing,
      commands: {
        strike: {
          handler: (p, ctx) => {
            ctx.edit(p.targetId, StatsComponent, (s) => {
              s.hp = Math.max(0, s.hp - p.dmg);
            });
            ctx.emitFact('strike', { dmg: p.dmg });
          },
        },
        heal: {
          handler: (p, ctx) => {
            ctx.edit(p.targetId, StatsComponent, (s) => {
              s.hp = Math.min(s.maxHp, s.hp + p.amount);
            });
            ctx.emitFact('heal', { amount: p.amount });
          },
        },
      },
    });
  }

  it('uses fast-path on matching prediction, rolls back & replays unacked inputs on misprediction, and emits confirmed facts once', () => {
    const server = makeSession('sync-v14');
    const client = makeSession('sync-v14');
    const log = new SessionPatchLog({ sessionId: 'room-recon', maxHistoryTicks: 32 });

    server.world.createEntity('boss').add(new StatsComponent({ hp: 100, maxHp: 100 }));
    const cp0 = log.record(server);
    expect(client.restoreCheckpoint(cp0).ok).toBe(true);

    const confirmedFacts: SessionFact[] = [];
    const reconciler = new SessionReconciler(client, {
      expectedSessionId: 'room-recon',
      onConfirmedFacts: (facts) => confirmedFacts.push(...facts),
    });

    // Tick 1: both predict same strike (fast-path)
    const strike1 = { type: 'strike' as const, actor: 'p1', seq: 1, tick: 1, payload: { targetId: 0, dmg: 10 } };
    server.submit(strike1);
    server.step(1);
    log.record(server);

    reconciler.predictInput(strike1);
    reconciler.stepPrediction(1);
    expect(confirmedFacts).toHaveLength(0); // Not yet confirmed

    const patch1 = log.createPatch(0, 1)!;
    const r1 = reconciler.reconcileWithPatch(patch1);
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.matched).toBe(true);
      expect(r1.rollbackPerformed).toBe(false);
    }
    expect(confirmedFacts).toHaveLength(1);
    expect(confirmedFacts[0]).toMatchObject({ tick: 1, type: 'strike', payload: { dmg: 10 } });

    // Tick 2: server applies an extra unpredicted heal; client predicts strike on T2, strike on T3, and queues future strike on T4
    const serverHeal = { type: 'heal' as const, actor: 'boss', seq: 1, tick: 2, payload: { targetId: 0, amount: 25 } };
    const clientStrike2 = { type: 'strike' as const, actor: 'p1', seq: 2, tick: 2, payload: { targetId: 0, dmg: 5 } };
    const clientStrike3 = { type: 'strike' as const, actor: 'p1', seq: 3, tick: 3, payload: { targetId: 0, dmg: 7 } };
    const clientStrike4 = { type: 'strike' as const, actor: 'p1', seq: 4, tick: 4, payload: { targetId: 0, dmg: 3 } };

    server.submit(serverHeal);
    server.submit(clientStrike2);
    server.step(1);
    log.record(server);

    reconciler.predictInput(clientStrike2);
    reconciler.stepPrediction(1);
    reconciler.predictInput(clientStrike3);
    reconciler.stepPrediction(1);
    reconciler.predictInput(clientStrike4); // future input beyond predicted tick 3

    // Before reconciliation, client boss HP = 100 - 10 - 5 - 7 = 78
    expect(client.world.getEntity(0)!.get(StatsComponent)!.hp).toBe(78);

    const patch2 = log.createPatch(1, 2)!;
    const r2 = reconciler.reconcileWithPatch(patch2);
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.matched).toBe(false);
      expect(r2.rollbackPerformed).toBe(true);
      expect(r2.replayedTicks).toBe(1);
      expect(r2.replayedInputs).toBe(1);
    }
    // After reconciliation, server healed +25 on T2, T3 strike replayed: 100 - 10 + 25 -> 100 (clamped) - 5 = 95, then T3 - 7 = 88
    expect(client.world.getEntity(0)!.get(StatsComponent)!.hp).toBe(88);
    expect(client.pendingInputCount).toBe(1); // T4 future input kept exactly once

    // Confirmed facts contain client-observed T1 & T2 predicted facts for confirmed ticks (no duplicate T3 fact).
    // (Server-only unpredicted 'heal' is reflected in authoritative patch state, not client-side local facts.)
    expect(confirmedFacts.filter((f) => f.tick === 2).map((f) => f.type)).toEqual(['strike']);
    expect(confirmedFacts.filter((f) => f.tick === 3)).toHaveLength(0);

    // Step T4 and confirm via checkpoint
    server.submit(clientStrike3);
    server.step(1);
    server.submit(clientStrike4);
    server.step(1);
    reconciler.stepPrediction(1);

    const cp4 = server.captureCheckpoint();
    const r4 = reconciler.reconcileWithCheckpoint(cp4);
    expect(r4.ok).toBe(true);
    if (r4.ok) {
      expect(r4.matched).toBe(true);
      expect(r4.rollbackPerformed).toBe(false);
    }
    expect(client.world.getEntity(0)!.get(StatsComponent)!.hp).toBe(
      server.world.getEntity(0)!.get(StatsComponent)!.hp,
    );
    reconciler.dispose();
  });

  it('reconciles seamlessly with incrementalHashing: true', () => {
    const server = makeSession('inc-recon', true);
    const client = makeSession('inc-recon', true);
    const log = new SessionPatchLog({ sessionId: 'inc-room' });
    server.world.createEntity('unit').add(new StatsComponent({ hp: 50, maxHp: 100 }));
    client.restoreCheckpoint(log.record(server));

    const recon = new SessionReconciler(client, { expectedSessionId: 'inc-room' });
    server.submit({ type: 'strike', actor: 'srv', seq: 1, tick: 1, payload: { targetId: 0, dmg: 15 } });
    server.step(1);
    log.record(server);
    recon.stepPrediction(1);

    const res = recon.reconcileWithPatch(log.createPatch(0, 1)!);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.rollbackPerformed).toBe(true);
      expect(client.world.getEntity(0)!.get(StatsComponent)!.hp).toBe(35);
      expect(client.computeStateHash()).toBe(server.computeStateHash());
    }
    recon.dispose();
  });
});

describe('v1.4.0 — Standard Subsystem State Codecs & createStateCodec', () => {
  it('separates RepeatNode progress per agent via BehaviorTreeMemory and round-trips state', () => {
    const mem = new BehaviorTreeMemory();
    const counter = new Map<string, number>();
    const leaf = new ActionNode((ctx) => {
      const id = String(ctx.agentId);
      const n = (counter.get(id) ?? 0) + 1;
      counter.set(id, n);
      return n === 1 ? 'SUCCESS' : n === 2 ? 'RUNNING' : 'SUCCESS';
    });
    const sharedTree = new RepeatNode(leaf, 3, 'burst-loop');

    const rA = new BehaviorTreeRunner(sharedTree, { agentId: 'a', agentMemory: mem });
    const rB = new BehaviorTreeRunner(sharedTree, { agentId: 'b', agentMemory: mem });

    expect(rA.tick()).toBe('RUNNING');
    const saved = mem.exportState();

    // Mutate further then restore
    expect(rB.tick()).toBe('RUNNING');
    mem.importState(saved);
    expect(mem.get('a', '__repeat:burst-loop')).toBe(1);
    expect(mem.get('b', '__repeat:burst-loop')).toBeUndefined();
  });

  it('restores DialogueSession without re-running onEnter rewards and preserves visitedChoices', () => {
    let enterRewards = 0;
    const tree: DialogueTreeData = {
      id: 'intro',
      initialNodeId: 'start',
      nodes: {
        start: {
          id: 'start',
          speaker: 'NPC',
          text: 'Hello',
          onEnter: () => {
            enterRewards++;
          },
          choices: [{ id: 'yes', text: 'Accept', targetNodeId: 'reward' }],
        },
        reward: {
          id: 'reward',
          speaker: 'NPC',
          text: 'Take this',
          onEnter: () => {
            enterRewards += 10;
          },
        },
      },
    };

    const s1 = new DialogueSession(tree);
    expect(enterRewards).toBe(1);
    s1.selectChoice('yes');
    s1.context.variables.set('gold', 42);
    expect(enterRewards).toBe(11);
    const saved = s1.exportState();

    const s2 = new DialogueSession(tree);
    const beforeRestore = enterRewards;
    s2.importState(saved);
    expect(enterRewards).toBe(beforeRestore); // onEnter NOT re-triggered!
    expect(s2.currentNodeId).toBe('reward');
    expect(s2.context.variables.get('gold')).toBe(42);
    expect(s2.visitedChoices).toEqual(['start:yes']);
  });

  it('resets stale pity state on GachaEngine.importState and round-trips pending queues via createStateCodec', () => {
    const gacha = new GachaEngine(
      [{ id: 'banner', tiers: [{ tier: 'SSR', baseRate: 0.01, items: ['hero_ssr'] }, { tier: 'R', baseRate: 0.99, items: ['sword_r'] }], hardPityCount: 5 }],
      new SeededRandom('gacha-seed'),
    );
    const saved0 = gacha.exportState();
    gacha.pullMultiple('banner', 3);
    expect(gacha.getPityState('banner').pityCount).toBe(3);

    gacha.importState(saved0);
    expect(gacha.getPityState('banner').pityCount).toBe(0);

    const combat = new CombatSystem();
    const skill = new SkillSystem();
    const move = new MovementSystem();
    const turn = new TurnSystem();

    combat.requestAttack({ attackerId: 0, targetId: 1, baseDamage: 15 });
    skill.useSkill({ casterId: 0, skillId: 'slash', targetIds: [1] });
    move.requestMove(0, 3, 4);

    const combatCodec = createStateCodec('combat-v1', combat);
    const skillCodec = createStateCodec('skill-v1', skill);
    const moveCodec = createStateCodec('move-v1', move);
    const turnCodec = createStateCodec('turn-v1', turn);

    const cSnap = combatCodec.exportState();
    const sSnap = skillCodec.exportState();
    const mSnap = moveCodec.exportState();
    const tSnap = turnCodec.exportState();

    combat.clearPending();
    skill.clearPending();
    move.clearPending();
    expect(combat.pendingCount).toBe(0);
    expect(skill.pendingCount).toBe(0);
    expect(move.pendingCount).toBe(0);

    combatCodec.importState(cSnap);
    skillCodec.importState(sSnap);
    moveCodec.importState(mSnap);
    turnCodec.importState(tSnap);

    expect(combat.pendingCount).toBe(1);
    expect(skill.pendingCount).toBe(1);
    expect(move.pendingCount).toBe(1);
  });
});

describe('v1.4.0 — Incremental Hashing (Bucket Merkle) & WorldDiffer Caching', () => {
  it('maintains 3-way hash parity across continuous, split checkpoint, and surgical patches with incrementalHashing: true', () => {
    type IncActions = {
      spawn: { x: number; y: number; hp: number; tag?: string };
      edit_hp: { id: number; delta: number };
      retag: { id: number; tag: string };
      remove: { id: number };
      board_set: { key: string; value: number };
      board_del: { key: string };
      rng_roll: { count: number };
    };

    const make = () =>
      createSimulationSession<IncActions>({
        seed: 'inc-parity',
        clock: { mode: 'turn' },
        incrementalHashing: true,
        hashBucketSize: 4,
        commands: {
          spawn: {
            handler: (p, ctx) => {
              const e = ctx.world.createEntity(...(p.tag ? [p.tag] : []));
              e.add(new StatsComponent({ hp: p.hp, maxHp: p.hp }));
              e.add(new PositionComponent(p.x, p.y));
              e.add(new TurnComponent({ initiative: 10 }));
            },
          },
          edit_hp: {
            handler: (p, ctx) => {
              ctx.edit(p.id, StatsComponent, (s) => {
                s.hp = Math.max(0, Math.min(s.maxHp, s.hp + p.delta));
              });
            },
          },
          retag: {
            handler: (p, ctx) => {
              ctx.world.getEntity(p.id)?.addTag(p.tag);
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
          rng_roll: {
            handler: (p, ctx) => {
              const r = ctx.rng('default');
              for (let i = 0; i < p.count; i++) r.nextUint32();
            },
          },
        },
      });

    const live = make();
    const replica = make();
    const log = new SessionPatchLog({ sessionId: 'inc-3way', maxHistoryTicks: 32 });
    replica.restoreCheckpoint(log.record(live));

    // Seed 20 entities across multiple buckets
    for (let i = 0; i < 20; i++) {
      live.submit({ type: 'spawn', actor: 'srv', seq: i + 1, tick: 1, payload: { x: i, y: i * 2, hp: 100 } });
    }
    const plan = [
      { tick: 2, type: 'edit_hp' as const, actor: 'srv', seq: 100, payload: { id: 3, delta: -20 } },
      { tick: 2, type: 'retag' as const, actor: 'srv', seq: 101, payload: { id: 12, tag: 'elite' } },
      { tick: 3, type: 'remove' as const, actor: 'srv', seq: 102, payload: { id: 7 } },
      { tick: 3, type: 'board_set' as const, actor: 'srv', seq: 103, payload: { key: 'wave', value: 2 } },
      { tick: 4, type: 'rng_roll' as const, actor: 'srv', seq: 104, payload: { count: 4 } },
      { tick: 5, type: 'board_del' as const, actor: 'srv', seq: 105, payload: { key: 'wave' } },
    ];

    for (let t = 1; t <= 5; t++) {
      for (const cmd of plan.filter((c) => c.tick === t)) live.submit(cmd);
      expect(live.step(1).ok).toBe(true);
      const cp = log.record(live);

      // Patch replica
      const patch = log.createPatch(t - 1, t)!;
      const applied = applySessionPatch(replica, patch, { expectedSessionId: 'inc-3way' });
      expect(applied.ok).toBe(true);
      expect(replica.computeStateHash()).toBe(live.computeStateHash());

      // Fresh checkpoint restore
      const split = make();
      expect(split.restoreCheckpoint(cp).ok).toBe(true);
      expect(split.computeStateHash()).toBe(live.computeStateHash());

      // Reject tampered patch without corrupting incremental cache
      const beforeHash = replica.computeStateHash();
      const bad = applySessionPatch(replica, { ...patch, tick: t + 1, baseTick: t, baseHash: beforeHash, hash: '0'.repeat(64) });
      expect(bad.ok).toBe(false);
      expect(replica.computeStateHash()).toBe(beforeHash);
    }
  });

  it('WorldDiffer signature cache produces exact deltas across tags, components, and blackboard changes', () => {
    const server = new World({ seed: 'wd-cache' });
    const client = new World({ seed: 'wd-cache' });
    const differ = new WorldDiffer();

    const snap0 = differ.captureSnapshot(server);
    expect(snap0.entities).toHaveLength(0);

    const e = server.createEntity('hero').add(new StatsComponent({ hp: 100, maxHp: 100 })).add(new PositionComponent(1, 2));
    server.blackboard.set('stage', 1);
    const d1 = differ.createDelta(server);
    WorldDiffer.applyDelta(client, d1);
    expect(client.hash({ includePrngState: false })).toBe(server.hash({ includePrngState: false }));

    // Unchanged delta
    const dEmpty = differ.createDelta(server);
    expect(dEmpty.created).toHaveLength(0);
    expect(dEmpty.updatedComponents).toHaveLength(0);
    expect(dEmpty.updatedTags).toBeUndefined();
    expect(dEmpty.blackboard).toBeUndefined();

    // Mutate tag, component, remove component, update & delete blackboard
    e.addTag('buffed');
    e.get(StatsComponent)!.hp = 77;
    e.remove(PositionComponent);
    server.blackboard.set('stage', 2);
    server.blackboard.set('temp', true);
    const d2 = differ.createDelta(server);
    WorldDiffer.applyDelta(client, d2);
    expect(client.hash({ includePrngState: false })).toBe(server.hash({ includePrngState: false }));

    server.blackboard.delete('temp');
    const d3 = differ.createDelta(server);
    WorldDiffer.applyDelta(client, d3);
    expect(client.hash({ includePrngState: false })).toBe(server.hash({ includePrngState: false }));
  });
});
