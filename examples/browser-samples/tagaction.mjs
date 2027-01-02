// Example 06: Real-time tag-action RPG using headless GameCore systems.
import {
  World,
  CombatSystem,
  StatusEffectSystem,
  FSMSystem,
  CueQueue,
  GachaEngine,
  WorldSerializer,
  IdentityComponent,
  ExtendedStatsComponent,
  FSMComponent,
  BarrierComponent,
  StatusEffectsComponent,
} from 'ryuis-gamecore';

const serializer = new WorldSerializer();
const round = (n) => Math.round(n * 100) / 100;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

const PARTY_ROSTER = [
  {
    slot: 0,
    key: 'kael',
    name: 'Kael',
    title: 'Gale Striker',
    element: 'aero',
    color: '#67f2c4',
    maxHp: 340,
    attack: 42,
    defense: 10,
    critRate: 25,
    awakeningId: 'kael_awakening',
  },
  {
    slot: 1,
    key: 'nyx',
    name: 'Nyx',
    title: 'Arc Duelist',
    element: 'electro',
    color: '#c084fc',
    maxHp: 310,
    attack: 46,
    defense: 8,
    critRate: 32,
    awakeningId: 'nyx_awakening',
  },
  {
    slot: 2,
    key: 'sera',
    name: 'Sera',
    title: 'Ember Warden',
    element: 'fusion',
    color: '#fb923c',
    maxHp: 360,
    attack: 32,
    defense: 12,
    critRate: 15,
    awakeningId: 'sera_awakening',
  },
];

const PLAYER_FSM_STATES = {
  idle: { canMove: true, canCast: true, canAttack: true },
  combo_1: { canMove: false, canCast: true, canAttack: true, duration: 300, fallbackState: 'idle' },
  combo_2: { canMove: false, canCast: true, canAttack: true, duration: 300, fallbackState: 'idle' },
  combo_3: { canMove: false, canCast: true, canAttack: true, duration: 400, fallbackState: 'idle' },
  dodge_iframe: { canMove: true, canCast: true, canAttack: true, duration: 350, fallbackState: 'idle' },
  counter: { canMove: false, canCast: true, canAttack: true, duration: 350, fallbackState: 'idle' },
  skill: { canMove: false, canCast: false, canAttack: true, duration: 400, fallbackState: 'idle' },
  ultimate: { canMove: false, canCast: false, canAttack: false, duration: 500, fallbackState: 'idle' },
  hitstun: { canMove: false, canCast: false, canAttack: false, duration: 300, fallbackState: 'idle' },
};

const BOSS_FSM_STATES = {
  idle: { fallbackState: 'idle' },
  windup_strike: { duration: 500, fallbackState: 'attack_active' },
  attack_active: { duration: 200, fallbackState: 'idle' },
  parryable_ring: { duration: 600, fallbackState: 'heavy_slam' },
  heavy_slam: { duration: 200, fallbackState: 'idle' },
  groggy: { duration: 2400, fallbackState: 'idle' },
};

export function makeTagAction(saved) {
  const world = new World({ seed: 'tag-action-trial-06' });
  const bb = world.blackboard;
  const cues = new CueQueue();

  const combat = new CombatSystem({ random: world.random, cueQueue: cues });
  const status = new StatusEffectSystem().setCueQueue(cues);
  const fsmSystem = new FSMSystem();

  world.addSystem(combat);
  world.addSystem(status);

  const gacha = new GachaEngine(
    [
      {
        id: 'featured_banner',
        hardPityCount: 80,
        softPityStart: 66,
        softPityRateIncrease: 0.06,
        pickupRate: 0.5,
        guaranteedNextPickup: true,
        tiers: [
          {
            tier: '5★',
            baseRate: 0.008,
            pickupItems: ['kael_awakening'],
            items: ['nyx_awakening', 'sera_awakening'],
          },
          {
            tier: '4★',
            baseRate: 0.092,
            items: ['greatsword_4', 'orb_4', 'blade_4'],
          },
          {
            tier: '3★',
            baseRate: 0.9,
            items: ['upgrade_core'],
          },
        ],
      },
    ],
    world.random,
  );

  let partyIds = [];
  let bossId;
  let awakenings = saved?.awakenings ? { ...saved.awakenings } : { kael: 0, nyx: 0, sera: 0 };
  let pullStats = saved?.pullStats
    ? { ...saved.pullStats, lastPulls: [...saved.pullStats.lastPulls] }
    : { totalPulls: 0, fiveStars: 0, fourStars: 0, lastPulls: [] };
  let recentCues = saved?.recentCues ? [...saved.recentCues] : [];
  let log = saved?.log ? [...saved.log] : ['Tag Action Trial started. Watch for Golden Parry rings & Red windups.'];
  let notice = '';

  const addLog = (line) => {
    log = [...log, line].slice(-8);
    notice = line;
  };
  const recordCue = (label) => {
    recentCues = [...recentCues, label].slice(-6);
  };

  const boss = () => world.getEntity(bossId);
  const unit = (slot) => world.getEntity(partyIds[slot]);
  const activeUnit = () => unit(bb.get('activeSlot', 0));
  const activeSpec = () => PARTY_ROSTER[bb.get('activeSlot', 0)];

  function applyBossStagger(amount) {
    const b = boss();
    const bExt = b.get(ExtendedStatsComponent);
    const bFsm = b.get(FSMComponent);
    if (bFsm.currentState === 'groggy') return false;
    const prev = bExt.getResource('stagger', 'maxStagger');
    const next = Math.max(0, round(prev - amount));
    bExt.setResource('stagger', next, 'maxStagger');
    if (next <= 0 && prev > 0) {
      bFsm.transitionTo('groggy', true);
      cues.emit('boss:break', { vfx: 'stagger_break', shake: 12 }, bossId);
      recordCue('stagger_break');
      addLog('BREAK! Obsidian Sentinel is GROGGY (1.6× DMG).');
      return true;
    }
    return false;
  }

  // Register elemental reactions via StatusReactionRegistry
  status.registerReaction({
    name: 'tempest_flare',
    statuses: ['aero', 'fusion'],
    consume: 'both',
    bonusDamage: 65,
    resultStatus: { id: 'burn', duration: 3000, tickDamage: 12 },
    cueEffect: 'vfx:tempest_flare',
  });
  status.registerReaction({
    name: 'overload_surge',
    statuses: ['fusion', 'electro'],
    consume: 'both',
    bonusDamage: 75,
    cueEffect: 'vfx:overload_surge',
    onReaction: () => {
      applyBossStagger(22);
    },
  });
  status.registerReaction({
    name: 'arc_conduct',
    statuses: ['electro', 'aero'],
    consume: 'both',
    bonusDamage: 55,
    cueEffect: 'vfx:arc_conduct',
    onReaction: () => {
      const ext = activeUnit().get(ExtendedStatsComponent);
      ext.setResource('ultEnergy', Math.min(100, ext.getResource('ultEnergy', 'maxUltEnergy') + 18), 'maxUltEnergy');
    },
  });

  world.bus.on('combat:damage', (ev) => {
    const atkName = world.getEntity(ev.attackerId)?.get(IdentityComponent)?.name ?? 'Unit';
    const crit = ev.isCritical ? ' CRIT!' : '';
    addLog(`${atkName} hit for ${round(ev.effective)}${crit}`);
  });
  world.bus.on('status:reaction', (ev) => {
    bb.increment('reactions', 1);
    recordCue(`rx:${ev.reactionName}`);
    addLog(`Reaction: ${ev.reactionName.toUpperCase()}!`);
  });
  world.bus.on('status:tick:damage', (ev) => {
    addLog(`Burn tick dealt ${round(ev.damage)}`);
  });

  if (saved) {
    serializer.deserialize(saved.world, world);
    partyIds = [...saved.partyIds];
    bossId = saved.bossId;
    if (saved.gacha) gacha.importState(saved.gacha);
    if (saved.bb) bb.fromJSON(saved.bb);
  } else {
    partyIds = PARTY_ROSTER.map((spec) => {
      const e = world.createEntity();
      e.addTag('party');
      e.add(new IdentityComponent(e.id, spec.name, spec.title))
        .add(
          new ExtendedStatsComponent({
            baseStats: {
              maxHp: spec.maxHp,
              attack: spec.attack,
              defense: spec.defense,
              critRate: spec.critRate,
              maxUltEnergy: 100,
              maxTagEnergy: 100,
              maxBurstGauge: 100,
            },
            currentResources: {
              hp: spec.maxHp,
              ultEnergy: 40,
              tagEnergy: 20,
              burstGauge: 0,
            },
          }),
        )
        .add(new FSMComponent({ initialState: 'idle', states: PLAYER_FSM_STATES }))
        .add(new BarrierComponent({ current: 0, max: 100 }))
        .add(new StatusEffectsComponent());
      return e.id;
    });

    const b = world.createEntity();
    b.addTag('boss');
    b.add(new IdentityComponent(b.id, 'Obsidian Sentinel'))
      .add(
        new ExtendedStatsComponent({
          baseStats: { maxHp: 1200, attack: 38, defense: 12, maxStagger: 100 },
          currentResources: { hp: 1200, stagger: 100 },
        }),
      )
      .add(new FSMComponent({ initialState: 'idle', states: BOSS_FSM_STATES }))
      .add(new StatusEffectsComponent());
    bossId = b.id;

    bb.set('activeSlot', 0);
    bb.set('timeScale', 1);
    bb.set('slowMoMs', 0);
    bb.set('parries', 0);
    bb.set('perfectDodges', 0);
    bb.set('reactions', 0);
    bb.set('tagSkills', 0);
    bb.set('tick', 0);
    bb.set('bossCycle', 0);
    bb.set('bossAttackResolved', false);
  }

  function gainGauges(actor, burst, tag, ult) {
    const ext = actor.get(ExtendedStatsComponent);
    ext.setResource('burstGauge', Math.min(100, ext.getResource('burstGauge', 'maxBurstGauge') + burst), 'maxBurstGauge');
    ext.setResource('tagEnergy', Math.min(100, ext.getResource('tagEnergy', 'maxTagEnergy') + tag), 'maxTagEnergy');
    ext.setResource('ultEnergy', Math.min(100, ext.getResource('ultEnergy', 'maxUltEnergy') + ult), 'maxUltEnergy');
  }

  function isBossDead() {
    return boss().get(ExtendedStatsComponent).getResource('hp', 'maxHp') <= 0;
  }

  function drainCues() {
    for (const c of cues.flush()) {
      if (c.payload?.vfx) recordCue(c.payload.vfx);
    }
  }

  function step(dtMs = 100) {
    bb.increment('tick', 1);
    const ts = bb.get('timeScale', 1);
    const bossDt = Math.max(1, Math.round(dtMs * ts));

    const b = boss();
    const bFsm = b.get(FSMComponent);
    const bExt = b.get(ExtendedStatsComponent);
    const prevBossState = bFsm.currentState;

    const r = activeUnit();
    const rFsm = r.get(FSMComponent);
    const rExt = r.get(ExtendedStatsComponent);

    // Tick party FSMs at full speed & boss FSM at bullet-time scaled delta
    fsmSystem.update(partyIds.map((id) => world.getEntity(id)), dtMs);
    if (!isBossDead()) {
      fsmSystem.update([b], bossDt);
    }

    const nextBossState = bFsm.currentState;

    // Boss state transitions
    if (!isBossDead()) {
      if (prevBossState === 'groggy' && nextBossState === 'idle') {
        bExt.setResource('stagger', bExt.get('maxStagger'), 'maxStagger');
        addLog('Boss recovered from GROGGY. Toughness restored.');
      }
      if (nextBossState === 'idle' && bFsm.stateTimer >= 600) {
        const cycle = bb.get('bossCycle', 0);
        const telegraph = cycle % 2 === 0 ? 'windup_strike' : 'parryable_ring';
        bb.set('bossCycle', cycle + 1);
        bb.set('bossAttackResolved', false);
        bFsm.transitionTo(telegraph, true);
        addLog(telegraph === 'parryable_ring' ? 'Boss flashes GOLDEN RING — Strike to PARRY!' : 'Boss winds up RED STRIKE — Dodge for bullet-time!');
      }
      if (
        (nextBossState === 'attack_active' || nextBossState === 'heavy_slam') &&
        !bb.get('bossAttackResolved', false)
      ) {
        bb.set('bossAttackResolved', true);
        const invuln = rFsm.currentState === 'dodge_iframe' || rFsm.currentState === 'ultimate';
        if (invuln) {
          addLog(`${activeSpec().name} i-framed through boss attack!`);
        } else if (rExt.getResource('hp', 'maxHp') > 0) {
          combat.requestAttack({
            attackerId: bossId,
            targetId: r.id,
            baseDamage: nextBossState === 'heavy_slam' ? 52 : 34,
            critChance: 0.05,
            cue: { vfx: 'boss_hit', shake: 6 },
          });
          rFsm.transitionTo('hitstun', true);
        }
      }
    }

    // Slow-mo decay
    const slowMo = bb.get('slowMoMs', 0);
    if (slowMo > 0) {
      const rem = Math.max(0, slowMo - dtMs);
      bb.set('slowMoMs', rem);
      if (rem === 0) bb.set('timeScale', 1);
    }

    world.update(dtMs);
    drainCues();
    return inspect();
  }

  function attack() {
    if (isBossDead()) return inspect();
    const r = activeUnit();
    const rFsm = r.get(FSMComponent);
    const rExt = r.get(ExtendedStatsComponent);
    const b = boss();
    const bFsm = b.get(FSMComponent);

    // Parry clash during boss golden ring!
    if (bFsm.currentState === 'parryable_ring') {
      bb.increment('parries', 1);
      rFsm.transitionTo('counter', true);
      const broke = applyBossStagger(45);
      if (!broke) bFsm.transitionTo('idle', true);
      bb.set('bossAttackResolved', true);
      combat.requestAttack({
        attackerId: r.id,
        targetId: bossId,
        baseDamage: Math.round(rExt.get('attack') * 1.9),
        critChance: clamp(rExt.get('critRate') / 100, 0, 1),
        cue: { vfx: 'parry_clash', shake: 10 },
      });
      gainGauges(r, 25, 25, 20);
      cues.emit('combat:parry', { vfx: 'parry_clash', flash: '#facc15' }, r.id, bossId);
      recordCue('parry_clash');
      addLog(`PARRY! ${activeSpec().name} shattered boss attack (-45 stagger).`);
      return step(100);
    }

    const nextCombo =
      rFsm.currentState === 'combo_1' ? 'combo_2' : rFsm.currentState === 'combo_2' ? 'combo_3' : 'combo_1';
    rFsm.transitionTo(nextCombo, true);

    const groggyMult = bFsm.currentState === 'groggy' ? 1.6 : 1;
    const burst = rExt.getResource('burstGauge', 'maxBurstGauge');
    if (burst >= 100) {
      rExt.setResource('burstGauge', 0, 'maxBurstGauge');
      combat.requestAttack({
        attackerId: r.id,
        targetId: bossId,
        baseDamage: Math.round(rExt.get('attack') * 2.2 * groggyMult),
        critChance: clamp(rExt.get('critRate') / 100, 0, 1),
        cue: { vfx: 'heavy_burst', shake: 8 },
      });
      applyBossStagger(18);
      status.applyStatus(b, activeSpec().element, 6000, r.id);
      gainGauges(r, 0, 22, 18);
      recordCue('heavy_burst');
      addLog(`HEAVY BURST by ${activeSpec().name}!`);
    } else {
      combat.requestAttack({
        attackerId: r.id,
        targetId: bossId,
        baseDamage: Math.round(rExt.get('attack') * groggyMult),
        critChance: clamp(rExt.get('critRate') / 100, 0, 1),
      });
      applyBossStagger(6);
      gainGauges(r, 20, 15, 12);
    }
    return step(100);
  }

  function skill() {
    if (isBossDead()) return inspect();
    const r = activeUnit();
    const rFsm = r.get(FSMComponent);
    const rExt = r.get(ExtendedStatsComponent);
    const b = boss();
    const bFsm = b.get(FSMComponent);
    const spec = activeSpec();

    rFsm.transitionTo('skill', true);
    const groggyMult = bFsm.currentState === 'groggy' ? 1.6 : 1;
    combat.requestAttack({
      attackerId: r.id,
      targetId: bossId,
      baseDamage: Math.round(rExt.get('attack') * 1.5 * groggyMult),
      critChance: clamp(rExt.get('critRate') / 100, 0, 1),
      cue: { vfx: `skill_${spec.element}` },
    });
    applyBossStagger(14);
    status.applyStatus(b, spec.element, 6000, r.id);
    gainGauges(r, 25, 25, 25);

    if (spec.key === 'sera') {
      for (const pid of partyIds) {
        const ally = world.getEntity(pid);
        const aExt = ally.get(ExtendedStatsComponent);
        aExt.setResource('hp', Math.min(aExt.get('maxHp'), aExt.getResource('hp', 'maxHp') + 35), 'maxHp');
        const bar = ally.get(BarrierComponent);
        bar.recharge(45);
      }
      addLog('Sera healed party +35 HP and granted Barrier.');
    } else {
      addLog(`${spec.name} Skill applied [${spec.element.toUpperCase()}].`);
    }
    return step(100);
  }

  function dodge() {
    const r = activeUnit();
    const rFsm = r.get(FSMComponent);
    const rExt = r.get(ExtendedStatsComponent);
    const b = boss();
    const bFsm = b.get(FSMComponent);

    rFsm.transitionTo('dodge_iframe', true);
    if (!isBossDead() && (bFsm.currentState === 'windup_strike' || bFsm.currentState === 'attack_active')) {
      bb.increment('perfectDodges', 1);
      bb.set('timeScale', 0.25);
      bb.set('slowMoMs', 600);
      bb.set('bossAttackResolved', true);
      gainGauges(r, 35, 30, 16);
      combat.requestAttack({
        attackerId: r.id,
        targetId: bossId,
        baseDamage: Math.round(rExt.get('attack') * 1.4),
        critChance: clamp(rExt.get('critRate') / 100 + 0.15, 0, 1),
        cue: { vfx: 'perfect_dodge', flash: '#67f2c4' },
      });
      applyBossStagger(12);
      recordCue('perfect_dodge');
      addLog(`PERFECT DODGE! Bullet-time 0.25× (600ms) + Counter!`);
    } else {
      addLog(`${activeSpec().name} dodged (i-frame 350ms).`);
    }
    return step(100);
  }

  function ultimate() {
    if (isBossDead()) return inspect();
    const r = activeUnit();
    const rFsm = r.get(FSMComponent);
    const rExt = r.get(ExtendedStatsComponent);
    const b = boss();
    const bFsm = b.get(FSMComponent);
    if (rExt.getResource('ultEnergy', 'maxUltEnergy') < 100) {
      notice = 'Ultimate requires 100 Energy.';
      return inspect();
    }
    rExt.setResource('ultEnergy', 0, 'maxUltEnergy');
    rFsm.transitionTo('ultimate', true);
    const groggyMult = bFsm.currentState === 'groggy' ? 1.4 : 1;
    combat.requestAttack({
      attackerId: r.id,
      targetId: bossId,
      baseDamage: Math.round(rExt.get('attack') * 3.2 * groggyMult),
      critChance: clamp(rExt.get('critRate') / 100 + 0.2, 0, 1),
      cue: { vfx: 'ultimate', shake: 14 },
    });
    applyBossStagger(28);
    status.applyStatus(b, activeSpec().element, 6000, r.id);
    gainGauges(r, 20, 35, 0);
    recordCue('ultimate');
    addLog(`ULTIMATE by ${activeSpec().name}!`);
    return step(100);
  }

  function swap(slot) {
    const target = Number(slot);
    if (!Number.isInteger(target) || target < 0 || target > 2) return inspect();
    const prevSlot = bb.get('activeSlot', 0);
    if (target === prevSlot) return inspect();

    const outgoing = unit(prevSlot);
    const outExt = outgoing.get(ExtendedStatsComponent);
    const hadTagEnergy = outExt.getResource('tagEnergy', 'maxTagEnergy') >= 100;
    if (hadTagEnergy) {
      outExt.setResource('tagEnergy', 0, 'maxTagEnergy');
    }

    bb.set('activeSlot', target);
    const incoming = activeUnit();
    const inSpec = activeSpec();
    const inExt = incoming.get(ExtendedStatsComponent);

    if (hadTagEnergy && !isBossDead()) {
      bb.increment('tagSkills', 1);
      combat.requestAttack({
        attackerId: incoming.id,
        targetId: bossId,
        baseDamage: Math.round(inExt.get('attack') * 1.8),
        critChance: clamp(inExt.get('critRate') / 100, 0, 1),
        cue: { vfx: 'tag_in_skill', flash: inSpec.color },
      });
      applyBossStagger(25);
      status.applyStatus(boss(), inSpec.element, 6000, incoming.id);
      gainGauges(incoming, 25, 15, 15);
      recordCue('tag_in_skill');
      addLog(`TAG-IN/OUT! ${inSpec.name} entered with [${inSpec.element.toUpperCase()}] burst.`);
      return step(100);
    }

    addLog(`Swapped to ${inSpec.name} (${inSpec.element.toUpperCase()}).`);
    return inspect();
  }

  function pull(count = 1) {
    const results = gacha.pullMultiple('featured_banner', count);
    const summary = [];
    for (const res of results) {
      pullStats.totalPulls++;
      if (res.tier === '5★') {
        pullStats.fiveStars++;
        const spec = PARTY_ROSTER.find((p) => p.awakeningId === res.itemId);
        if (spec) {
          awakenings[spec.key] = (awakenings[spec.key] ?? 0) + 1;
          const entity = unit(spec.slot);
          entity.get(ExtendedStatsComponent).addModifier({
            sourceId: `awakening:${spec.key}:${awakenings[spec.key]}`,
            stat: 'attack',
            percent: 0.12,
          });
          summary.push(`5★ ${spec.name} A${awakenings[spec.key]}`);
        } else {
          summary.push(`5★ ${res.itemId}`);
        }
      } else if (res.tier === '4★') {
        pullStats.fourStars++;
        summary.push(`4★ ${res.itemId}`);
      }
    }
    pullStats.lastPulls = results.map((r) => `${r.tier}:${r.itemId}`).slice(-10);
    addLog(
      summary.length > 0
        ? `Summon ×${count}: ${summary.join(', ')}`
        : `Summon ×${count}: ${results.length}× 3★ (pity ${gacha.getPityState('featured_banner').pityCount}/80)`,
    );
    return inspect();
  }

  function inspect() {
    const activeSlot = bb.get('activeSlot', 0);
    const b = boss();
    const bExt = b.get(ExtendedStatsComponent);
    const bFsm = b.get(FSMComponent);
    const bStatus = b.get(StatusEffectsComponent);

    const party = PARTY_ROSTER.map((spec) => {
      const e = unit(spec.slot);
      const ext = e.get(ExtendedStatsComponent);
      const fsm = e.get(FSMComponent);
      const bar = e.get(BarrierComponent);
      return {
        slot: spec.slot,
        key: spec.key,
        name: spec.name,
        element: spec.element,
        color: spec.color,
        active: spec.slot === activeSlot,
        hp: round(ext.getResource('hp', 'maxHp')),
        maxHp: round(ext.get('maxHp')),
        barrier: round(bar.current),
        attack: round(ext.get('attack')),
        critRate: round(ext.get('critRate')),
        burstGauge: round(ext.getResource('burstGauge', 'maxBurstGauge')),
        tagEnergy: round(ext.getResource('tagEnergy', 'maxTagEnergy')),
        ultEnergy: round(ext.getResource('ultEnergy', 'maxUltEnergy')),
        fsm: fsm.currentState,
        awakening: awakenings[spec.key] ?? 0,
      };
    });

    const pity = gacha.getPityState('featured_banner');
    return {
      tick: bb.get('tick', 0),
      activeSlot,
      active: party[activeSlot],
      party,
      boss: {
        name: 'Obsidian Sentinel',
        hp: round(bExt.getResource('hp', 'maxHp')),
        maxHp: round(bExt.get('maxHp')),
        stagger: round(bExt.getResource('stagger', 'maxStagger')),
        maxStagger: round(bExt.get('maxStagger')),
        fsm: bFsm.currentState,
        timer: bFsm.stateTimer,
        statuses: bStatus.all.map((s) => s.id),
      },
      timeScale: bb.get('timeScale', 1),
      slowMoMs: bb.get('slowMoMs', 0),
      parries: bb.get('parries', 0),
      perfectDodges: bb.get('perfectDodges', 0),
      reactions: bb.get('reactions', 0),
      tagSkills: bb.get('tagSkills', 0),
      gacha: {
        pityCount: pity.pityCount,
        isGuaranteedPickup: pity.isGuaranteedPickup,
        totalPulls: pullStats.totalPulls,
        fiveStars: pullStats.fiveStars,
        fourStars: pullStats.fourStars,
        awakenings: { ...awakenings },
        lastPulls: [...pullStats.lastPulls],
      },
      cues: recentCues.slice(),
      hash: world.hash({ includePrngState: true }),
      log: log.slice(),
      notice,
    };
  }

  function save() {
    return {
      world: serializer.toJSON(world, { includePrngState: true }),
      gacha: gacha.exportState(),
      bb: bb.toJSON(),
      partyIds: [...partyIds],
      bossId,
      awakenings: { ...awakenings },
      pullStats: { ...pullStats, lastPulls: [...pullStats.lastPulls] },
      recentCues: [...recentCues],
      log: [...log],
    };
  }

  return { step, attack, skill, dodge, ultimate, swap, pull, inspect, save };
}
