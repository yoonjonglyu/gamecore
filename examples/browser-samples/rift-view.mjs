// Example 05 presentation adapter: 60fps Canvas 2D with interpolation, particles, and smart Auto-Pilot.
// Zero impact on headless simulation determinism in rift.mjs.
import { makeRift, ARENA_W, ARENA_H } from './rift.mjs';

const $ = (id) => document.getElementById(id);
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');

const RARITY = {
  common: { color: '#cbd5e1', bg: '#1e293b' },
  uncommon: { color: '#60a5fa', bg: '#172554' },
  rare: { color: '#facc15', bg: '#422006' },
  legendary: { color: '#fb923c', bg: '#431407' },
};

const stepMs = 100;
let model = makeRift();
let saved = null;
let previous = model.inspect();
let current = model.inspect();
let playing = !new URLSearchParams(location.search).has('paused');
let autoPilot = true;
let lag = 0;
let lastNow = performance.now();
let waveClearWait = 0;
let featureBanner = { text: 'SPATIAL HASH AOE · AFFIX LOOT', color: '#67f2c4', ttl: 2.6 };
let shake = 0;
let whirlAngle = 0;
let cleaveFlash = 0;
let heroFacing = 1;
let heroHitFlash = 0;
let camX = ARENA_W * 0.5;
let camY = ARENA_H * 0.5;
let lastLogCount = '';

const particles = [];
const floaters = [];
const enemyHitFlash = new Map();
const prevEnemyHp = new Map();
let prevHeroHp = current.hero.hp;
let prevLootCount = current.lootDropped;
let prevLevel = current.hero.level;
let prevEquipCount = current.equippedCount;

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function addParticle(x, y, vx, vy, color, size, life) {
  particles.push({ x, y, vx, vy, color, size, life, maxLife: life });
}

function addFloater(x, y, text, color, scale = 1) {
  floaters.push({ x, y, vy: -38, text, color, scale, life: 1.0, maxLife: 1.0 });
}

function burst(wx, wy, color, count = 10, speed = 2.6) {
  for (let i = 0; i < count; i++) {
    const ang = (Math.PI * 2 * i) / count + Math.random() * 0.4;
    const spd = speed * (0.4 + Math.random() * 0.8);
    addParticle(wx, wy, Math.cos(ang) * spd, Math.sin(ang) * spd, color, 2.5 + Math.random() * 2.5, 0.35 + Math.random() * 0.3);
  }
}

function worldToScreen(wx, wy) {
  const ox = 54;
  const oy = 84;
  const aw = 852;
  const ah = 468;
  const shakeX = shake > 0.2 ? (Math.random() - 0.5) * shake : 0;
  const shakeY = shake > 0.2 ? (Math.random() - 0.5) * shake : 0;
  const px = ox + ((wx - camX) * 0.08 + wx) / ARENA_W * aw + shakeX;
  const py = oy + ((wy - camY) * 0.06 + wy) / ARENA_H * ah + shakeY;
  return [px, py];
}

function inspectSnapshotDiff(snap) {
  // Enemy HP deltas -> hit flash + floating numbers
  const seen = new Set();
  for (const e of snap.enemies) {
    seen.add(e.id);
    const prev = prevEnemyHp.get(e.id);
    if (prev !== undefined && e.hp < prev) {
      const dmg = Math.round(prev - e.hp);
      const isBig = dmg >= 35;
      enemyHitFlash.set(e.id, 0.16);
      const [sx, sy] = worldToScreen(e.x, e.y);
      addFloater(sx + (Math.random() - 0.5) * 18, sy - 34, isBig ? `-${dmg}!` : `-${dmg}`, isBig ? '#fde047' : '#ffffff', isBig ? 1.2 : 1);
      burst(e.x, e.y, isBig ? '#fde047' : '#fb923c', isBig ? 12 : 6, isBig ? 3.2 : 2.0);
      shake = Math.max(shake, isBig ? 7 : 3);
    }
    prevEnemyHp.set(e.id, e.hp);
  }
  for (const id of Array.from(prevEnemyHp.keys())) {
    if (!seen.has(id)) prevEnemyHp.delete(id);
  }

  // Hero HP delta
  if (snap.hero.hp < prevHeroHp) {
    const dmg = Math.round(prevHeroHp - snap.hero.hp);
    const [sx, sy] = worldToScreen(snap.hero.x, snap.hero.y);
    addFloater(sx, sy - 42, `-${dmg}`, '#fb7185', 1.05);
    heroHitFlash = 0.18;
    shake = Math.max(shake, 5);
  } else if (snap.hero.hp > prevHeroHp) {
    const heal = Math.round(snap.hero.hp - prevHeroHp);
    if (heal >= 2) {
      const [sx, sy] = worldToScreen(snap.hero.x, snap.hero.y);
      addFloater(sx + 16, sy - 44, `+${heal}`, '#67f2c4', 0.9);
    }
  }
  prevHeroHp = snap.hero.hp;

  if (snap.lootDropped > prevLootCount) {
    const newest = snap.groundLoot.at(-1);
    if (newest) {
      const col = (RARITY[newest.rarity] ?? RARITY.common).color;
      featureBanner = { text: `${newest.rarity.toUpperCase()} DROP · AFFIX ROLLED`, color: col, ttl: 2.2 };
      burst(newest.x, newest.y, col, 16, 3.4);
    }
  }
  prevLootCount = snap.lootDropped;

  if (snap.equippedCount > prevEquipCount) {
    const [sx, sy] = worldToScreen(snap.hero.x, snap.hero.y);
    addFloater(sx, sy - 58, 'UPGRADE EQUIPPED!', '#67f2c4', 1.15);
    featureBanner = { text: 'EQUIPMENT SYSTEM · STAT BOOST', color: '#67f2c4', ttl: 2.2 };
  }
  prevEquipCount = snap.equippedCount;

  if (snap.hero.level > prevLevel) {
    const [sx, sy] = worldToScreen(snap.hero.x, snap.hero.y);
    addFloater(sx, sy - 70, `LEVEL ${snap.hero.level}!`, '#fde047', 1.35);
    burst(snap.hero.x, snap.hero.y, '#fde047', 22, 4.2);
  }
  prevLevel = snap.hero.level;

  if (snap.cleaveRingMs > 0) {
    cleaveFlash = 0.28;
    featureBanner = { text: 'SPATIAL HASH · WHIRLWIND AOE', color: '#67f2c4', ttl: 1.4 };
  }
}

function commitSnapshot(nextSnap) {
  previous = current;
  current = nextSnap;
  inspectSnapshotDiff(nextSnap);
  updateDom(nextSnap);
}

function resetVisualTrackers(snap) {
  particles.length = 0;
  floaters.length = 0;
  enemyHitFlash.clear();
  prevEnemyHp.clear();
  for (const e of snap.enemies) prevEnemyHp.set(e.id, e.hp);
  prevHeroHp = snap.hero.hp;
  prevLootCount = snap.lootDropped;
  prevLevel = snap.hero.level;
  prevEquipCount = snap.equippedCount;
  waveClearWait = 0;
  cleaveFlash = 0;
  shake = 0;
  heroHitFlash = 0;
  camX = snap.hero.x;
  camY = snap.hero.y;
}

function runAutoPilot() {
  const s = current;
  if (s.hero.hp <= 0) {
    playing = false;
    return;
  }
  if (s.groundLoot.length > 0 && s.aliveEnemies <= 3) {
    commitSnapshot(model.loot());
    return;
  }
  if (s.aliveEnemies === 0) {
    if (s.groundLoot.length > 0) {
      commitSnapshot(model.loot());
      return;
    }
    waveClearWait++;
    if (waveClearWait >= 10) {
      waveClearWait = 0;
      commitSnapshot(model.nextWave());
      featureBanner = { text: `WAVE ${current.wave} INCOMING`, color: '#fb923c', ttl: 1.8 };
    } else {
      commitSnapshot(model.step(stepMs));
    }
    return;
  }
  waveClearWait = 0;
  if (s.hero.barrier <= 0 && s.hero.hp < s.hero.maxHp * 0.85) {
    commitSnapshot(model.barrier());
    return;
  }
  // Find nearest enemy
  let nearest = s.enemies[0];
  let bestD = Infinity;
  for (const e of s.enemies) {
    const d = Math.hypot(e.x - s.hero.x, e.y - s.hero.y);
    if (d < bestD) {
      bestD = d;
      nearest = e;
    }
  }
  if (nearest.x >= s.hero.x) heroFacing = 1;
  else heroFacing = -1;

  if (bestD <= 4.3) {
    if (s.tick % 3 === 0) commitSnapshot(model.fireball());
    else commitSnapshot(model.cleave());
  } else if (bestD <= 8.5 && s.tick % 2 === 0) {
    commitSnapshot(model.fireball());
  } else {
    const dx = Math.sign(nearest.x - s.hero.x);
    const dy = Math.sign(nearest.y - s.hero.y);
    commitSnapshot(model.move(dx, dy));
  }
}

function advanceSimTick() {
  if (autoPilot) runAutoPilot();
  else commitSnapshot(model.step(stepMs));
}

function drawFloorAndAtmosphere(timeSec) {
  // Deep stone crypt background
  const bg = ctx.createRadialGradient(480, 300, 80, 480, 300, 620);
  bg.addColorStop(0, '#132132');
  bg.addColorStop(1, '#070e18');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 960, 600);

  // Arena slab
  const ox = 54;
  const oy = 84;
  const aw = 852;
  const ah = 468;
  ctx.fillStyle = '#0c1623';
  ctx.fillRect(ox - 6, oy + 8, aw + 12, ah + 12);
  ctx.fillStyle = '#111e2e';
  ctx.fillRect(ox, oy, aw, ah);

  // Beveled stone tiles (matching 3m SpatialHashGrid cells)
  const cellW = (3 / ARENA_W) * aw;
  const cellH = (3 / ARENA_H) * ah;
  for (let gx = 0; gx < 8; gx++) {
    for (let gy = 0; gy < 5; gy++) {
      const tx = ox + gx * cellW;
      const ty = oy + gy * cellH;
      const tw = Math.min(cellW, ox + aw - tx);
      const th = Math.min(cellH, oy + ah - ty);
      if (tw <= 0 || th <= 0) continue;
      ctx.fillStyle = (gx + gy) % 2 === 0 ? '#142437' : '#122031';
      ctx.fillRect(tx + 1, ty + 1, tw - 2, th - 2);
      ctx.strokeStyle = 'rgba(103, 242, 196, 0.08)';
      ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, th - 1);
    }
  }

  // Arcane center sigil
  const [cx, cy] = worldToScreen(ARENA_W * 0.5, ARENA_H * 0.5);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, 0.62);
  ctx.rotate(timeSec * 0.14);
  ctx.strokeStyle = 'rgba(103, 242, 196, 0.14)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 128, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 96, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 96, Math.sin(a) * 96);
    ctx.lineTo(Math.cos(a) * 128, Math.sin(a) * 128);
    ctx.stroke();
  }
  ctx.restore();

  // Corner flickering braziers
  const flicker = 0.85 + Math.sin(timeSec * 11.3) * 0.15;
  for (const [bx, by] of [[ox + 26, oy + 26], [ox + aw - 26, oy + 26], [ox + 26, oy + ah - 26], [ox + aw - 26, oy + ah - 26]]) {
    const glow = ctx.createRadialGradient(bx, by, 2, bx, by, 84 * flicker);
    glow.addColorStop(0, 'rgba(251, 146, 60, 0.28)');
    glow.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(bx, by, 84 * flicker, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#334155';
    ctx.beginPath();
    ctx.arc(bx, by, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fb923c';
    ctx.beginPath();
    ctx.arc(bx, by - 2, 5 * flicker, 0, Math.PI * 2);
    ctx.fill();
  }

  // Arena border
  ctx.strokeStyle = '#31506b';
  ctx.lineWidth = 2;
  ctx.strokeRect(ox, oy, aw, ah);
  ctx.lineWidth = 1;
}

function drawLootBeam(g, timeSec) {
  const [gx, gy] = worldToScreen(g.x, g.y);
  const rc = (RARITY[g.rarity] ?? RARITY.common).color;
  const pulse = 0.82 + Math.sin(timeSec * 6 + g.x) * 0.18;
  const beamH = g.rarity === 'legendary' ? 145 : g.rarity === 'rare' ? 115 : 88;
  const beamW = g.rarity === 'legendary' ? 16 : 11;

  // Vertical pillar glow
  const grad = ctx.createLinearGradient(gx, gy - beamH, gx, gy + 4);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(0.65, rc + '55');
  grad.addColorStop(1, rc + 'dd');
  ctx.fillStyle = grad;
  ctx.fillRect(gx - beamW / 2, gy - beamH, beamW, beamH + 4);

  // Ground halo
  ctx.strokeStyle = rc + 'bb';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(gx, gy + 2, 16 * pulse, 8 * pulse, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 1;

  // Floating loot nameplate
  const label = g.name.length > 22 ? g.name.slice(0, 21) + '…' : g.name;
  ctx.font = '600 10px ui-monospace, monospace';
  const tw = Math.min(180, ctx.measureText(label).width + 14);
  const py = gy - 26 - Math.sin(timeSec * 3.5 + g.y) * 3;
  ctx.fillStyle = 'rgba(7, 14, 24, 0.88)';
  ctx.fillRect(gx - tw / 2, py - 12, tw, 18);
  ctx.strokeStyle = rc;
  ctx.strokeRect(gx - tw / 2, py - 12, tw, 18);
  ctx.fillStyle = rc;
  ctx.textAlign = 'center';
  ctx.fillText(label, gx, py);
}

function drawActor(x, y, opts) {
  const { color, bob = 0, facing = 1, elite = false, dead = false, flash = false, scale = 1 } = opts;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Contact shadow
  ctx.fillStyle = 'rgba(4, 9, 16, 0.65)';
  ctx.beginPath();
  ctx.ellipse(0, 18, 20, 9, 0, 0, Math.PI * 2);
  ctx.fill();

  if (dead) {
    ctx.fillStyle = '#5c3c31';
    ctx.fillRect(-16, 4, 32, 10);
    ctx.restore();
    return;
  }

  const fill = flash ? '#ffffff' : color;
  // Cloak / torso
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(-13, -4 + bob);
  ctx.lineTo(13, -4 + bob);
  ctx.lineTo(17, 16);
  ctx.lineTo(-17, 16);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#09111c';
  ctx.stroke();

  // Head
  ctx.fillStyle = fill;
  ctx.fillRect(-9, -22 + bob, 18, 18);
  ctx.strokeStyle = '#09111c';
  ctx.strokeRect(-9, -22 + bob, 18, 18);

  // Glowing visor / eyes
  ctx.fillStyle = elite ? '#0a0f18' : '#0b1623';
  ctx.fillRect(-6, -15 + bob, 4, 4);
  ctx.fillRect(2, -15 + bob, 4, 4);

  // Elite crown
  if (elite) {
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.moveTo(-10, -23 + bob);
    ctx.lineTo(-6, -32 + bob);
    ctx.lineTo(0, -26 + bob);
    ctx.lineTo(6, -32 + bob);
    ctx.lineTo(10, -23 + bob);
    ctx.closePath();
    ctx.fill();
  }

  // Weapon blade
  ctx.save();
  ctx.scale(facing, 1);
  ctx.fillStyle = '#e2eef8';
  ctx.beginPath();
  ctx.moveTo(15, 4 + bob);
  ctx.lineTo(24, -18 + bob);
  ctx.lineTo(28, -14 + bob);
  ctx.lineTo(19, 8 + bob);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.restore();
}

function drawCanvas(alpha, timeSec, dtSec) {
  // Smooth camera tracking
  const prevHx = previous.hero.x;
  const prevHy = previous.hero.y;
  const curHx = current.hero.x;
  const curHy = current.hero.y;
  const hxW = lerp(prevHx, curHx, alpha);
  const hyW = lerp(prevHy, curHy, alpha);
  camX = lerp(camX, hxW, Math.min(1, dtSec * 6));
  camY = lerp(camY, hyW, Math.min(1, dtSec * 6));

  drawFloorAndAtmosphere(timeSec);

  // Ground loot beams behind/around actors
  for (const g of current.groundLoot) {
    drawLootBeam(g, timeSec);
  }

  // Whirlwind spatial radius ring + spinning dual blades
  const [hx, hy] = worldToScreen(hxW, hyW);
  if (cleaveFlash > 0 || current.cleaveRingMs > 0) {
    const t = Math.max(cleaveFlash / 0.28, current.cleaveRingMs / 300);
    const rad = (4.6 / ARENA_W) * 852;
    ctx.save();
    ctx.translate(hx, hy);
    const grad = ctx.createRadialGradient(0, 0, rad * 0.2, 0, 0, rad);
    grad.addColorStop(0, `rgba(103, 242, 196, ${0.06 * t})`);
    grad.addColorStop(1, `rgba(103, 242, 196, ${0.32 * t})`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(103, 242, 196, ${0.85 * t})`;
    ctx.lineWidth = 4;
    for (let k = 0; k < 2; k++) {
      ctx.beginPath();
      ctx.arc(0, 0, rad * 0.96, whirlAngle + k * Math.PI, whirlAngle + k * Math.PI + 1.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Depth-sorted entities (hero + enemies)
  const prevById = new Map(previous.enemies.map((e) => [e.id, e]));
  const drawList = current.enemies.map((e) => {
    const pe = prevById.get(e.id) ?? e;
    return {
      kind: 'enemy',
      e,
      wx: lerp(pe.x, e.x, alpha),
      wy: lerp(pe.y, e.y, alpha),
    };
  });
  drawList.push({ kind: 'hero', wx: hxW, wy: hyW });
  drawList.sort((a, b) => a.wy - b.wy);

  for (const item of drawList) {
    const [sx, sy] = worldToScreen(item.wx, item.wy);
    if (item.kind === 'enemy') {
      const e = item.e;
      const bob = Math.sin(timeSec * 5.2 + e.id) * 2.2;
      if (e.elite) {
        ctx.save();
        ctx.translate(sx, sy + 12);
        ctx.rotate(timeSec * 1.4);
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.ellipse(0, 0, 30, 14, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      drawActor(sx, sy, {
        color: e.elite ? '#facc15' : '#f59e0b',
        bob,
        facing: hxW < item.wx ? -1 : 1,
        elite: e.elite,
        flash: (enemyHitFlash.get(e.id) ?? 0) > 0,
        scale: e.elite ? 1.15 : 0.96,
      });
      // Compact enemy HP / Barrier bars
      const bw = e.elite ? 58 : 42;
      ctx.fillStyle = '#09121d';
      ctx.fillRect(sx - bw / 2, sy - (e.elite ? 42 : 34), bw, 5);
      ctx.fillStyle = e.elite ? '#facc15' : '#fb923c';
      ctx.fillRect(sx - bw / 2 + 1, sy - (e.elite ? 41 : 33), (bw - 2) * Math.max(0, e.hp / e.maxHp), 3);
      if (e.barrier > 0) {
        ctx.fillStyle = '#60a5fa';
        ctx.fillRect(sx - bw / 2, sy - 48, bw * Math.max(0, Math.min(1, e.barrier / Math.max(45, e.barrier))), 3);
      }
      if (e.statuses.length) {
        ctx.font = '700 9px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = e.statuses.includes('burn') ? '#fb923c' : '#f87171';
        ctx.fillText(e.statuses.map((s) => s.toUpperCase()).join('·'), sx, sy + 30);
      }
    } else {
      const bob = Math.sin(timeSec * 6.5) * 2.4;
      if (current.hero.barrier > 0) {
        ctx.strokeStyle = 'rgba(96, 165, 250, 0.72)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(sx, sy + 2, 28 + Math.sin(timeSec * 4) * 2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 1;
      }
      drawActor(sx, sy, {
        color: '#67f2c4',
        bob,
        facing: heroFacing,
        dead: current.hero.hp <= 0,
        flash: heroHitFlash > 0,
        scale: 1.08,
      });
      ctx.fillStyle = '#09121d';
      ctx.fillRect(sx - 28, sy - 38, 56, 6);
      ctx.fillStyle = '#67f2c4';
      ctx.fillRect(sx - 27, sy - 37, 54 * Math.max(0, current.hero.hp / current.hero.maxHp), 4);
      ctx.font = '700 10px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#a7f3d0';
      ctx.fillText(`LV${current.hero.level} RIFTWALKER`, sx, sy + 33);
    }
  }

  // Piercing fireball orbs + trail particles
  for (const p of current.projectiles) {
    const [px, py] = worldToScreen(p.x, p.y);
    const glow = ctx.createRadialGradient(px, py, 2, px, py, 26);
    glow.addColorStop(0, 'rgba(254, 240, 138, 0.95)');
    glow.addColorStop(0.4, 'rgba(251, 146, 60, 0.65)');
    glow.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(px, py, 26, 0, Math.PI * 2);
    ctx.fill();
    if (playing && Math.random() < 0.7) {
      addParticle(p.x + (Math.random() - 0.5) * 0.25, p.y + (Math.random() - 0.5) * 0.25, (Math.random() - 0.5) * 0.8, -0.8, '#fb923c', 3, 0.25);
    }
  }

  // Particles
  for (let i = particles.length - 1; i >= 0; i--) {
    const pt = particles[i];
    pt.x += pt.vx * dtSec;
    pt.y += pt.vy * dtSec;
    pt.life -= dtSec;
    if (pt.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    const [px, py] = worldToScreen(pt.x, pt.y);
    const a = pt.life / pt.maxLife;
    ctx.globalAlpha = a;
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(px, py, pt.size * a, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Floating combat numbers
  for (let i = floaters.length - 1; i >= 0; i--) {
    const f = floaters[i];
    f.y += f.vy * dtSec;
    f.vy *= 0.94;
    f.life -= dtSec;
    if (f.life <= 0) {
      floaters.splice(i, 1);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = Math.min(1, (f.life / f.maxLife) * 1.4);
    ctx.font = `700 ${Math.round(14 * f.scale)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#07101b';
    ctx.fillText(f.text, f.x + 1, f.y + 1);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
    ctx.restore();
  }

  // Top HUD bar inside canvas
  ctx.fillStyle = 'rgba(7, 14, 24, 0.72)';
  ctx.fillRect(0, 0, 960, 56);
  ctx.strokeStyle = '#20384f';
  ctx.beginPath();
  ctx.moveTo(0, 56.5);
  ctx.lineTo(960, 56.5);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.font = '700 13px ui-monospace, monospace';
  ctx.fillStyle = '#67f2c4';
  ctx.fillText(`WAVE ${current.wave}`, 26, 26);
  ctx.font = '500 11px ui-monospace, monospace';
  ctx.fillStyle = '#8da9c2';
  ctx.fillText(`PACK ${current.aliveEnemies} ALIVE  ·  ${current.slain} SLAIN  ·  ${current.lootDropped} DROPS`, 26, 44);

  // Active engine feature callout badge
  if (featureBanner.ttl > 0) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, featureBanner.ttl);
    ctx.font = '700 11px ui-monospace, monospace';
    const bw = ctx.measureText(featureBanner.text).width + 24;
    ctx.fillStyle = 'rgba(12, 27, 42, 0.92)';
    ctx.fillRect(480 - bw / 2, 16, bw, 24);
    ctx.strokeStyle = featureBanner.color;
    ctx.strokeRect(480 - bw / 2, 16, bw, 24);
    ctx.textAlign = 'center';
    ctx.fillStyle = featureBanner.color;
    ctx.fillText(featureBanner.text, 480, 32);
    ctx.restore();
  }

  ctx.textAlign = 'right';
  ctx.font = '600 11px ui-monospace, monospace';
  ctx.fillStyle = autoPilot && playing ? '#fde047' : '#94a3b8';
  ctx.fillText(autoPilot && playing ? 'AUTO-PILOT ACTIVE' : playing ? 'MANUAL LIVE' : 'PAUSED', 934, 26);
  ctx.fillStyle = '#7fa0bc';
  ctx.fillText(`CELL 3m × 3m  ·  TICK ${current.tick}`, 934, 44);

  // Subtle footer legend
  ctx.textAlign = 'left';
  ctx.font = '500 11px ui-monospace, monospace';
  ctx.fillStyle = '#6b8aa6';
  ctx.fillText('SPATIAL GRID: DASHED TILES   ·   WHIRLWIND RADIUS: 4.6m   ·   LOOT BEAMS: RARITY AFFIX ROLLS', 54, 578);

  if (current.hero.hp <= 0) {
    ctx.fillStyle = 'rgba(10, 19, 31, 0.65)';
    ctx.fillRect(280, 250, 400, 96);
    ctx.strokeStyle = '#fb7185';
    ctx.strokeRect(280, 250, 400, 96);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fb7185';
    ctx.font = '700 26px system-ui, sans-serif';
    ctx.fillText('RIFTWALKER FALLEN', 480, 294);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '500 13px system-ui, sans-serif';
    ctx.fillText('Click Reset to start a fresh run', 480, 322);
  }
}

function updateDom(s) {
  const modePill = $('mode');
  modePill.textContent = s.hero.hp <= 0 ? 'Defeated' : playing ? (autoPilot ? 'Live · Auto' : 'Live · Manual') : 'Paused';
  modePill.className = 'pill' + (playing && s.hero.hp > 0 ? ' is-live' : '');

  $('wave').textContent = `W${s.wave} · ${s.slain} slain`;
  $('vitals').textContent = `${s.hero.hp}/${s.hero.maxHp}`;
  $('barrierVal').textContent = `${s.hero.barrier}/${s.hero.barrierMax}`;
  $('hpBar').style.width = `${Math.max(0, Math.min(100, (s.hero.hp / s.hero.maxHp) * 100))}%`;
  $('barBar').style.width = `${Math.max(0, Math.min(100, (s.hero.barrier / Math.max(1, s.hero.barrierMax)) * 100))}%`;

  $('statAtk').textContent = s.hero.attack;
  $('statCrit').textContent = `${s.hero.critChance}%`;
  $('statLs').textContent = `${s.hero.lifesteal}%`;
  $('statDef').textContent = s.hero.defense;

  const gearEl = $('gear');
  gearEl.replaceChildren(
    ...['weapon', 'armor', 'accessory'].map((slot) => {
      const item = s.equipped[slot];
      const row = document.createElement('div');
      row.className = 'gear-slot';
      const dot = document.createElement('span');
      dot.className = 'gear-dot';
      dot.style.background = item ? (RARITY[item.rarity] ?? RARITY.common).color : '#334155';
      const txt = document.createElement('span');
      txt.className = 'gear-name';
      txt.textContent = item ? item.name : `${slot}: empty`;
      if (item) txt.style.color = (RARITY[item.rarity] ?? RARITY.common).color;
      row.append(dot, txt);
      return row;
    }),
  );

  $('lootInfo').textContent = `${s.groundLoot.length} drop / ${s.hero.bagCount} bag`;
  $('hash').textContent = s.hash.slice(0, 12);
  $('notice').textContent = s.notice || s.log.at(-1) || '';
  $('play').textContent = playing ? 'Pause' : 'Run';
  const apBtn = $('autopilot');
  apBtn.textContent = autoPilot ? 'Auto-Pilot: ON' : 'Auto-Pilot: OFF';
  apBtn.classList.toggle('is-on', autoPilot);

  const key = s.log.join('\n');
  if (key !== lastLogCount) {
    lastLogCount = key;
    $('log').replaceChildren(
      ...s.log
        .slice()
        .reverse()
        .map((line) => {
          const li = document.createElement('li');
          li.textContent = line;
          return li;
        }),
    );
  }
}

function pause() {
  playing = false;
  lag = 0;
  updateDom(current);
}

function manualAction(fn) {
  autoPilot = false;
  commitSnapshot(fn());
}

function bindControls() {
  $('play').onclick = () => {
    if (playing) pause();
    else {
      playing = true;
      lastNow = performance.now();
      updateDom(current);
    }
  };
  $('autopilot').onclick = () => {
    autoPilot = !autoPilot;
    if (autoPilot && !playing) {
      playing = true;
      lastNow = performance.now();
    }
    updateDom(current);
  };
  $('step').onclick = () => {
    pause();
    commitSnapshot(model.step(stepMs));
  };
  const dirs = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
  for (const [id, [dx, dy]] of Object.entries(dirs)) {
    $(id).onclick = () => {
      if (dx !== 0) heroFacing = Math.sign(dx);
      manualAction(() => model.move(dx, dy));
    };
  }
  $('cleave').onclick = () => manualAction(() => model.cleave());
  $('fireball').onclick = () => manualAction(() => model.fireball());
  $('barrier').onclick = () => manualAction(() => model.barrier());
  $('loot').onclick = () => manualAction(() => model.loot());
  $('wave-btn').onclick = () => manualAction(() => model.nextWave());
  $('save').onclick = () => {
    pause();
    saved = model.save();
    $('load').disabled = false;
    $('notice').textContent = `Checkpoint saved · wave ${saved.wave} · hash ${current.hash.slice(0, 10)}`;
  };
  $('load').onclick = () => {
    if (!saved) return;
    pause();
    model = makeRift(saved);
    previous = model.inspect();
    current = previous;
    resetVisualTrackers(current);
    updateDom(current);
    $('notice').textContent = `Checkpoint resumed · hash ${current.hash.slice(0, 10)}`;
  };
  $('reset').onclick = () => {
    model = makeRift();
    previous = model.inspect();
    current = previous;
    resetVisualTrackers(current);
    autoPilot = true;
    playing = true;
    lastNow = performance.now();
    updateDom(current);
  };
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const map = {
      w: 'north', ArrowUp: 'north',
      s: 'south', ArrowDown: 'south',
      a: 'west', ArrowLeft: 'west',
      d: 'east', ArrowRight: 'east',
      q: 'cleave', e: 'fireball', r: 'barrier', f: 'loot',
      ' ': 'play',
    };
    const id = map[e.key] ?? map[e.key.toLowerCase()];
    if (id) {
      e.preventDefault();
      $(id).click();
    }
  });
}

function loop(now) {
  const dtSec = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
  if (playing) {
    lag += Math.min(250, Math.max(0, now - lastNow));
    while (lag >= stepMs) {
      advanceSimTick();
      lag -= stepMs;
    }
  }
  lastNow = now;

  shake = Math.max(0, shake - dtSec * 24);
  cleaveFlash = Math.max(0, cleaveFlash - dtSec);
  heroHitFlash = Math.max(0, heroHitFlash - dtSec);
  featureBanner.ttl = Math.max(0, featureBanner.ttl - dtSec);
  whirlAngle += dtSec * 15;
  for (const [id, t] of enemyHitFlash.entries()) {
    const nt = t - dtSec;
    if (nt <= 0) enemyHitFlash.delete(id);
    else enemyHitFlash.set(id, nt);
  }

  drawCanvas(playing ? lag / stepMs : 1, now / 1000, dtSec);
  requestAnimationFrame(loop);
}

bindControls();
resetVisualTrackers(current);
updateDom(current);
window.sample = { inspect: () => model.inspect(), pause };
requestAnimationFrame(loop);
