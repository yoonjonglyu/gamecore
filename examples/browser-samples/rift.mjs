// Example 05: Hack & Slash ARPG using headless GameCore ECS systems.
import {
  World,
  DataManager,
  CombatSystem,
  StatusEffectSystem,
  EquipmentSystem,
  InventorySystem,
  ProgressionSystem,
  SpatialGridSystem,
  CueQueue,
  WorldSerializer,
  DropTable,
  AffixGenerator,
  IdentityComponent,
  ExtendedStatsComponent,
  PositionComponent,
  BarrierComponent,
  InventoryComponent,
  EquipmentComponent,
  ProgressionComponent,
  StatusEffectsComponent,
  StatModsComponent,
} from 'ryuis-gamecore';

export const ARENA_W = 24;
export const ARENA_H = 14;

const serializer = new WorldSerializer();
const round = (n) => Math.round(n * 100) / 100;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

const BASE_GEAR = [
  { id: 'iron_blade', name: 'Iron Blade', slot: 'weapon', weaponType: 'sword', baseStats: { attack: 14, critChance: 4 } },
  { id: 'crypt_axe', name: 'Crypt Axe', slot: 'weapon', weaponType: 'axe', baseStats: { attack: 19, lifesteal: 3 } },
  { id: 'obsidian_plate', name: 'Obsidian Plate', slot: 'armor', baseStats: { defense: 8, maxHp: 45 } },
  { id: 'blood_ring', name: 'Blood Ring', slot: 'accessory', baseStats: { critChance: 6, lifesteal: 5 } },
];

const NORMAL_RARITY = new DropTable('normal_rarity', [
  { itemId: 'common', weight: 35 },
  { itemId: 'uncommon', weight: 35 },
  { itemId: 'rare', weight: 22 },
  { itemId: 'legendary', weight: 8 },
]);

const ELITE_RARITY = new DropTable('elite_rarity', [
  { itemId: 'rare', weight: 60 },
  { itemId: 'legendary', weight: 40 },
]);

const GEAR_TABLE = new DropTable('gear_pool', [
  { itemId: 'iron_blade', weight: 30 },
  { itemId: 'crypt_axe', weight: 25 },
  { itemId: 'obsidian_plate', weight: 25 },
  { itemId: 'blood_ring', weight: 20 },
]);

function makeAffixGenerator() {
  const gen = new AffixGenerator();
  gen.setRarityRule({ rarity: 'common', minPrefixes: 0, maxPrefixes: 0, minSuffixes: 0, maxSuffixes: 0 });
  gen.setRarityRule({ rarity: 'uncommon', minPrefixes: 1, maxPrefixes: 1, minSuffixes: 0, maxSuffixes: 1 });
  gen.setRarityRule({ rarity: 'rare', minPrefixes: 1, maxPrefixes: 2, minSuffixes: 1, maxSuffixes: 1 });
  gen.setRarityRule({ rarity: 'legendary', minPrefixes: 2, maxPrefixes: 2, minSuffixes: 2, maxSuffixes: 2 });

  const prefixes = [
    { id: 'blazing', name: 'Blazing', type: 'prefix', stat: 'attack', minValue: 5, maxValue: 14, weight: 100 },
    { id: 'executioner', name: "Executioner's", type: 'prefix', stat: 'critChance', minValue: 4, maxValue: 12, weight: 90 },
    { id: 'vampiric', name: 'Vampiric', type: 'prefix', stat: 'lifesteal', minValue: 3, maxValue: 9, weight: 85 },
    { id: 'fortified', name: 'Fortified', type: 'prefix', stat: 'defense', minValue: 3, maxValue: 10, weight: 90 },
  ];
  const suffixes = [
    { id: 'titans', name: 'of Titans', type: 'suffix', stat: 'maxHp', minValue: 25, maxValue: 70, weight: 100 },
    { id: 'thorns', name: 'of Thorns', type: 'suffix', stat: 'thorns', minValue: 4, maxValue: 12, weight: 85 },
    { id: 'slaughter', name: 'of Slaughter', type: 'suffix', stat: 'attack', minValue: 4, maxValue: 12, weight: 95 },
  ];

  for (const rarity of ['uncommon', 'rare', 'legendary']) {
    const scale = rarity === 'legendary' ? 1.6 : rarity === 'rare' ? 1.25 : 1;
    gen.registerAffixes(
      rarity,
      [...prefixes, ...suffixes].map((a) => ({
        ...a,
        minValue: Math.round(a.minValue * scale),
        maxValue: Math.round(a.maxValue * scale),
      })),
    );
  }
  return gen;
}

function itemScore(stats) {
  return round(
    (stats.attack ?? 0) * 3 +
      (stats.critChance ?? 0) * 2 +
      (stats.lifesteal ?? 0) * 2 +
      (stats.defense ?? 0) * 2 +
      (stats.thorns ?? 0) * 1 +
      (stats.maxHp ?? 0) * 0.15,
  );
}

function registerGearDef(data, record) {
  data.items.register({
    id: record.id,
    name: record.name,
    category: record.slot === 'weapon' ? 'weapon' : record.slot === 'armor' ? 'armor' : 'accessory',
    stackLimit: 1,
    value: Math.round(record.score * 5),
    spec: {
      slot: record.slot,
      rarity: record.rarity,
      ...(record.weaponType ? { weaponType: record.weaponType } : {}),
      ...record.stats,
    },
  });
}

export function makeRift(saved) {
  const world = new World({ seed: 'rift-crypt-05' });
  const data = new DataManager();
  const cues = new CueQueue();
  const affixGen = makeAffixGenerator();

  const combat = new CombatSystem({ random: world.random, cueQueue: cues });
  const status = new StatusEffectSystem().setCueQueue(cues);
  const inventory = new InventorySystem();
  const equipment = new EquipmentSystem(data);
  const progression = new ProgressionSystem();
  const spatial = new SpatialGridSystem({ gridOptions: { cellSize: 3 } });

  for (const sys of [combat, status, inventory, equipment, progression, spatial]) {
    world.addSystem(sys);
  }

  let heroId;
  let wave = saved?.wave ?? 1;
  let slain = saved?.slain ?? 0;
  let itemSeq = saved?.itemSeq ?? 0;
  let dynamicItems = saved?.dynamicItems ? saved.dynamicItems.map((d) => ({ ...d, stats: { ...d.stats } })) : [];
  let groundLoot = saved?.groundLoot ? saved.groundLoot.map((g) => ({ ...g, stats: { ...g.stats } })) : [];
  let projectiles = saved?.projectiles ? saved.projectiles.map((p) => ({ ...p })) : [];
  let handledDead = new Set(saved?.handledDead ?? []);
  let recentCues = saved?.recentCues ? [...saved.recentCues] : [];
  let cleaveRingMs = saved?.cleaveRingMs ?? 0;
  let tick = saved?.tick ?? 0;
  let log = saved?.log ? [...saved.log] : ['Rift Crypt opened. Clear the pack and claim randomized affix loot.'];
  let notice = '';

  const addLog = (line) => {
    log = [...log, line].slice(-8);
    notice = line;
  };

  const hero = () => world.getEntity(heroId);
  const liveEnemies = () =>
    world.entities.filter((e) => e.hasTag('enemy') && (e.get(ExtendedStatsComponent)?.getResource('hp', 'maxHp') ?? 0) > 0);
  const allEnemies = () => world.entities.filter((e) => e.hasTag('enemy'));

  function recordCue(label) {
    recentCues = [...recentCues, label].slice(-6);
  }

  function spawnWave(waveNum) {
    const scale = 1 + (waveNum - 1) * 0.28;
    const spots = [
      { kind: 'Skeleton', x: 9.2, y: 5.5, hp: 55, atk: 12, def: 2, elite: false },
      { kind: 'Skeleton', x: 9.6, y: 8.2, hp: 55, atk: 12, def: 2, elite: false },
      { kind: 'Ghoul', x: 11.4, y: 4.1, hp: 48, atk: 15, def: 1, elite: false },
      { kind: 'Ghoul', x: 11.8, y: 9.8, hp: 48, atk: 15, def: 1, elite: false },
      { kind: 'Rift Warden', x: 14.5, y: 7.0, hp: 130, atk: 20, def: 5, elite: true },
    ];
    for (const s of spots) {
      const e = world.createEntity();
      e.addTag('enemy');
      if (s.elite) e.addTag('elite');
      const maxHp = Math.round(s.hp * scale);
      e.add(new IdentityComponent(e.id, s.elite ? `Elite ${s.kind} W${waveNum}` : `${s.kind} W${waveNum}`))
        .add(new PositionComponent({ x: s.x, y: s.y }))
        .add(
          new ExtendedStatsComponent({
            baseStats: {
              maxHp,
              attack: Math.round(s.atk * scale),
              defense: Math.round(s.def * scale),
            },
            currentResources: { hp: maxHp },
          }),
        )
        .add(new StatusEffectsComponent());
      if (s.elite) {
        const bMax = Math.round(45 * scale);
        e.add(new BarrierComponent({ current: bMax, max: bMax }));
      }
    }
    spatial.rebuildDerivedState(world.entities);
    addLog(`Wave ${waveNum} spawned (4 minions + 1 Elite Warden).`);
  }

  world.bus.on('combat:damage', (ev) => {
    const atkName = ev.attackerId === heroId ? 'Riftwalker' : world.getEntity(ev.attackerId)?.get(IdentityComponent)?.name ?? 'Enemy';
    const critMark = ev.isCritical ? ' CRIT!' : '';
    addLog(`${atkName} dealt ${round(ev.effective)}${critMark}${ev.barrierAbsorbed > 0 ? ` (${round(ev.barrierAbsorbed)} barrier)` : ''}`);
  });
  world.bus.on('status:tick:damage', (ev) => {
    addLog(`DoT (${ev.statusId}) dealt ${round(ev.damage)}`);
  });
  world.bus.on('equipment:equipped', (ev) => {
    const item = data.items.get(ev.itemId);
    if (item) addLog(`Equipped ${item.name} (${ev.slot})`);
  });
  world.bus.on('progression:levelup', (ev) => {
    addLog(`Level up! ${ev.oldLevel} → ${ev.newLevel}`);
  });

  if (saved) {
    for (const def of dynamicItems) registerGearDef(data, def);
    serializer.deserialize(saved.world, world);
    heroId = saved.heroId;
    spatial.rebuildDerivedState(world.entities);
  } else {
    const h = world.createEntity();
    h.addTag('player');
    h.add(new IdentityComponent(h.id, 'Riftwalker'))
      .add(new PositionComponent({ x: 5.5, y: 7.0 }))
      .add(new BarrierComponent({ current: 40, max: 40 }))
      .add(new InventoryComponent({ maxSlots: 20 }))
      .add(new EquipmentComponent())
      .add(new ProgressionComponent({ growth: { maxHp: 20, attack: 3, defense: 1 } }))
      .add(new StatusEffectsComponent())
      .add(new StatModsComponent())
      .add(
        new ExtendedStatsComponent({
          baseStats: { maxHp: 220, attack: 26, defense: 6, critChance: 15, lifesteal: 10, thorns: 8 },
          currentResources: { hp: 220 },
        }),
      );
    heroId = h.id;
    world.update(16);
    spawnWave(wave);
  }

  function processSlainEnemies() {
    for (const e of allEnemies()) {
      const ext = e.get(ExtendedStatsComponent);
      if (!ext || ext.getResource('hp', 'maxHp') > 0 || handledDead.has(e.id)) continue;
      handledDead.add(e.id);
      slain++;
      const isElite = e.hasTag('elite');
      progression.addExp(heroId, isElite ? 90 : 35);

      const rarityRoll = (isElite ? ELITE_RARITY : NORMAL_RARITY).rollWeighted(1, world.random)[0];
      const baseRoll = GEAR_TABLE.rollWeighted(1, world.random)[0];
      const rarity = String(rarityRoll.itemId);
      const base = BASE_GEAR.find((g) => g.id === baseRoll.itemId) ?? BASE_GEAR[0];
      const generated = affixGen.generate(
        { id: base.id, name: base.name, baseStats: base.baseStats },
        rarity,
        world.random,
      );
      const id = `item_${++itemSeq}`;
      const score = itemScore(generated.stats);
      const record = {
        id,
        name: generated.fullName,
        rarity,
        slot: base.slot,
        ...(base.weaponType ? { weaponType: base.weaponType } : {}),
        stats: { ...generated.stats },
        score,
      };
      registerGearDef(data, record);
      dynamicItems.push(record);

      const ep = e.get(PositionComponent);
      groundLoot.push({
        id,
        name: generated.fullName,
        rarity,
        slot: base.slot,
        score,
        x: round(ep?.x ?? 8),
        y: round(ep?.y ?? 7),
        stats: { ...generated.stats },
      });
      recordCue(`drop:${rarity}`);
      addLog(`Loot dropped [${rarity.toUpperCase()}]: ${generated.fullName}`);
    }
  }

  function drainCues() {
    const flushed = cues.flush();
    for (const c of flushed) {
      if (c.payload?.vfx) recordCue(c.payload.vfx);
    }
  }

  function clampHeroHp() {
    const ext = hero()?.get(ExtendedStatsComponent);
    if (!ext) return;
    const maxHp = ext.get('maxHp');
    if (ext.getResource('hp', 'maxHp') > maxHp) {
      ext.setResource('hp', maxHp, 'maxHp');
    }
  }

  function step(dtMs = 100) {
    tick++;
    if (cleaveRingMs > 0) cleaveRingMs = Math.max(0, cleaveRingMs - dtMs);

    const h = hero();
    const hp = h.get(PositionComponent);
    const hExt = h.get(ExtendedStatsComponent);
    const heroAlive = hExt.getResource('hp', 'maxHp') > 0;

    // 1. Advance projectiles & collide via SpatialGridSystem
    const nextProjectiles = [];
    for (const p of projectiles) {
      p.x = round(p.x + p.vx * (dtMs / 1000));
      p.y = round(p.y + p.vy * (dtMs / 1000));
      p.lifeMs -= dtMs;
      if (p.lifeMs <= 0 || p.x < 0 || p.x > ARENA_W || p.y < 0 || p.y > ARENA_H) continue;

      const nearby = spatial.queryRadius(p.x, p.y, 1.45);
      for (const n of nearby) {
        if (n.entityId === heroId || p.hitIds.includes(n.entityId)) continue;
        const target = world.getEntity(n.entityId);
        if (!target || !target.hasTag('enemy')) continue;
        const tExt = target.get(ExtendedStatsComponent);
        if (!tExt || tExt.getResource('hp', 'maxHp') <= 0) continue;

        p.hitIds.push(n.entityId);
        const atk = hExt.get('attack');
        const crit = clamp(hExt.get('critChance') / 100, 0, 1);
        const ls = clamp(hExt.get('lifesteal') / 100, 0, 1);
        combat.requestAttack({
          attackerId: heroId,
          targetId: target.id,
          baseDamage: Math.round(atk * 1.25),
          damageType: 'magical',
          armorPen: 0.3,
          critChance: crit,
          lifesteal: ls,
          cue: { vfx: 'fireball_hit', sfx: 'boom' },
        });
        status.applyStatus(target, 'burn', 3000, heroId, 1, 2, {
          tickInterval: 1000,
          tickDamage: 12,
        });
      }
      nextProjectiles.push(p);
    }
    projectiles = nextProjectiles;

    // 2. Steer living enemies toward hero & melee attack with thorns reflection
    if (heroAlive) {
      const thorns = clamp(hExt.get('thorns') / 100, 0, 0.8);
      for (const e of liveEnemies()) {
        const ep = e.get(PositionComponent);
        const dx = hp.x - ep.x;
        const dy = hp.y - ep.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1.75) {
          const speed = e.hasTag('elite') ? 2.1 : 2.6;
          const stepDist = Math.min(dist - 1.4, speed * (dtMs / 1000));
          ep.x = round(clamp(ep.x + (dx / dist) * stepDist, 1, ARENA_W - 1));
          ep.y = round(clamp(ep.y + (dy / dist) * stepDist, 1, ARENA_H - 1));
        } else {
          combat.requestAttack({
            attackerId: e.id,
            targetId: heroId,
            reflected: thorns,
            critChance: 0.05,
            cue: { vfx: 'enemy_hit' },
          });
        }
      }
    }

    world.update(dtMs);
    processSlainEnemies();
    world.update(1); // Flush pending XP / level-up
    clampHeroHp();
    drainCues();
    return inspect();
  }

  function move(dx, dy) {
    const h = hero();
    const hp = h.get(PositionComponent);
    hp.x = round(clamp(hp.x + dx * 1.5, 1, ARENA_W - 1));
    hp.y = round(clamp(hp.y + dy * 1.5, 1, ARENA_H - 1));
    spatial.syncEntity(h);
    return step(100);
  }

  function cleave() {
    const h = hero();
    const hp = h.get(PositionComponent);
    const hExt = h.get(ExtendedStatsComponent);
    if (hExt.getResource('hp', 'maxHp') <= 0) {
      notice = 'Hero defeated. Reset to retry.';
      return inspect();
    }
    const radius = 4.6;
    const nearby = spatial.queryRadius(hp.x, hp.y, radius);
    let hits = 0;
    const atk = hExt.get('attack');
    const crit = clamp(hExt.get('critChance') / 100, 0, 1);
    const ls = clamp(hExt.get('lifesteal') / 100, 0, 1);

    for (const n of nearby) {
      if (n.entityId === heroId) continue;
      const target = world.getEntity(n.entityId);
      if (!target || !target.hasTag('enemy')) continue;
      if ((target.get(ExtendedStatsComponent)?.getResource('hp', 'maxHp') ?? 0) <= 0) continue;
      hits++;
      combat.requestAttack({
        attackerId: heroId,
        targetId: target.id,
        baseDamage: Math.round(atk * 1.15),
        critChance: crit,
        lifesteal: ls,
        cue: { vfx: 'whirlwind', sfx: 'slash' },
      });
      status.applyStatus(target, 'bleed', 3000, heroId, 1, 3, {
        tickInterval: 1000,
        tickDamage: 8,
      });
    }
    cleaveRingMs = 300;
    cues.emit('skill:cast', { vfx: 'whirlwind', tag: 'aoe' }, heroId);
    addLog(`Whirlwind swept ${hits} ${hits === 1 ? 'enemy' : 'enemies'} (r=${radius}m).`);
    return step(100);
  }

  function fireball() {
    const h = hero();
    const hp = h.get(PositionComponent);
    if (h.get(ExtendedStatsComponent).getResource('hp', 'maxHp') <= 0) {
      notice = 'Hero defeated. Reset to retry.';
      return inspect();
    }
    const enemies = liveEnemies();
    let dirX = 1;
    let dirY = 0;
    if (enemies.length > 0) {
      let best = enemies[0];
      let bestD = Infinity;
      for (const e of enemies) {
        const ep = e.get(PositionComponent);
        const d = Math.hypot(ep.x - hp.x, ep.y - hp.y);
        if (d < bestD) {
          bestD = d;
          best = e;
        }
      }
      const ep = best.get(PositionComponent);
      const len = Math.max(0.001, bestD);
      dirX = (ep.x - hp.x) / len;
      dirY = (ep.y - hp.y) / len;
    }
    const speed = 13;
    projectiles.push({
      x: round(hp.x + dirX * 0.6),
      y: round(hp.y + dirY * 0.6),
      vx: round(dirX * speed),
      vy: round(dirY * speed),
      lifeMs: 1400,
      hitIds: [],
    });
    cues.emit('skill:cast', { vfx: 'fireball_cast', tag: 'projectile' }, heroId);
    addLog('Launched piercing Fireball orb.');
    return step(100);
  }

  function barrier() {
    const h = hero();
    const b = h.get(BarrierComponent);
    if (b.max < 80) b.addBarrier(20);
    const gained = b.recharge(b.max);
    cues.emit('skill:cast', { vfx: 'bone_armor', tag: 'buff' }, heroId);
    recordCue('bone_armor');
    addLog(`Bone Barrier active (${round(b.current)}/${round(b.max)}, +${round(gained)}).`);
    return inspect();
  }

  function loot() {
    const h = hero();
    const inv = h.get(InventoryComponent);
    const eq = h.get(EquipmentComponent);
    const picked = groundLoot.length;
    if (picked === 0) {
      notice = 'No loot on the ground.';
      return inspect();
    }

    const toEvaluate = [...groundLoot];
    groundLoot = [];
    for (const drop of toEvaluate) {
      inv.add(drop.id, 1, { maxStack: 1 });
    }

    let equippedNow = 0;
    for (const drop of toEvaluate) {
      const cur = eq.getSlot(drop.slot);
      const curRecord = cur ? dynamicItems.find((d) => d.id === cur.defId) : undefined;
      const curScore = curRecord?.score ?? 0;
      if (drop.score > curScore) {
        equipment.requestEquip({ entityId: heroId, slot: drop.slot, itemId: drop.id });
        world.update(1);
        equippedNow++;
      }
    }
    clampHeroHp();
    addLog(`Picked up ${picked} item(s), auto-equipped ${equippedNow} upgrade(s).`);
    return inspect();
  }

  function nextWave() {
    wave++;
    spawnWave(wave);
    return inspect();
  }

  function inspect() {
    const h = hero();
    const hp = h.get(PositionComponent);
    const hExt = h.get(ExtendedStatsComponent);
    const b = h.get(BarrierComponent);
    const eq = h.get(EquipmentComponent);
    const inv = h.get(InventoryComponent);
    const prog = h.get(ProgressionComponent);

    const equippedSlots = {};
    let equippedCount = 0;
    for (const slot of ['weapon', 'armor', 'accessory']) {
      const item = eq.getSlot(slot);
      if (item) {
        equippedCount++;
        const rec = dynamicItems.find((d) => d.id === item.defId);
        equippedSlots[slot] = rec ? { id: rec.id, name: rec.name, rarity: rec.rarity, score: rec.score } : { id: item.defId };
      }
    }

    const enemies = liveEnemies().map((e) => {
      const ep = e.get(PositionComponent);
      const ext = e.get(ExtendedStatsComponent);
      const eb = e.get(BarrierComponent);
      const st = e.get(StatusEffectsComponent);
      return {
        id: e.id,
        name: e.get(IdentityComponent)?.name ?? 'Enemy',
        elite: e.hasTag('elite'),
        x: round(ep.x),
        y: round(ep.y),
        hp: round(ext.getResource('hp', 'maxHp')),
        maxHp: round(ext.get('maxHp')),
        barrier: eb ? round(eb.current) : 0,
        statuses: st ? st.all.map((s) => s.id) : [],
      };
    });

    return {
      tick,
      wave,
      slain,
      aliveEnemies: enemies.length,
      hero: {
        x: round(hp.x),
        y: round(hp.y),
        hp: round(hExt.getResource('hp', 'maxHp')),
        maxHp: round(hExt.get('maxHp')),
        barrier: round(b.current),
        barrierMax: round(b.max),
        attack: round(hExt.get('attack')),
        defense: round(hExt.get('defense')),
        critChance: round(hExt.get('critChance')),
        lifesteal: round(hExt.get('lifesteal')),
        thorns: round(hExt.get('thorns')),
        level: prog.level,
        xp: prog.currentExp,
        bagCount: inv.items.length,
      },
      equippedCount,
      equipped: equippedSlots,
      enemies,
      projectiles: projectiles.map((p) => ({ x: p.x, y: p.y })),
      groundLoot: groundLoot.map((g) => ({ id: g.id, name: g.name, rarity: g.rarity, slot: g.slot, score: g.score, x: g.x, y: g.y })),
      lootDropped: dynamicItems.length,
      cleaveRingMs,
      cues: recentCues.slice(),
      hash: world.hash({ includePrngState: true }),
      log: log.slice(),
      notice,
    };
  }

  function save() {
    return {
      world: serializer.toJSON(world, { includePrngState: true }),
      heroId,
      wave,
      slain,
      itemSeq,
      dynamicItems: dynamicItems.map((d) => ({ ...d, stats: { ...d.stats } })),
      groundLoot: groundLoot.map((g) => ({ ...g, stats: { ...g.stats } })),
      projectiles: projectiles.map((p) => ({ ...p, hitIds: [...p.hitIds] })),
      handledDead: Array.from(handledDead),
      recentCues: [...recentCues],
      cleaveRingMs,
      tick,
      log: [...log],
    };
  }

  return { step, move, cleave, fireball, barrier, loot, nextWave, inspect, save };
}
