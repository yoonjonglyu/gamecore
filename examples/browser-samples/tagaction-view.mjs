// Example 06 presentation adapter: 60fps Canvas 2D action stage with telegraphs, bullet-time & Auto-Pilot.
// Zero impact on headless simulation determinism in tagaction.mjs.
import { makeTagAction } from './tagaction.mjs';

const $ = (id) => document.getElementById(id);
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');

const ELEM_COLOR = {
  aero: '#67f2c4',
  electro: '#c084fc',
  fusion: '#fb923c',
  burn: '#f87171',
};

const stepMs = 100;
let model = makeTagAction();
let saved = null;
let current = model.inspect();
let playing = !new URLSearchParams(location.search).has('paused');
let autoPilot = true;
let lag = 0;
let lastNow = performance.now();
let shake = 0;
let flashAlpha = 0;
let flashColor = '#ffffff';
let bossHpLag = current.boss.hp;
let bossRecoil = 0;
let heroLunge = 0;
let slashTimer = 0;
let slashColor = '#67f2c4';
let banner = { text: 'ELEMENTAL REACTIONS · PARRY · BULLET-TIME', color: '#67f2c4', ttl: 2.6, big: false };
let lastLogKey = '';
let autoCooldown = 0;

const particles = [];
const floaters = [];
const afterimages = [];
let prevBossHp = current.boss.hp;
let prevParries = 0;
let prevDodges = 0;
let prevReactions = 0;
let prevTags = 0;
let prevBossFsm = current.boss.fsm;

function addParticle(x, y, vx, vy, color, size, life) {
  particles.push({ x, y, vx, vy, color, size, life, maxLife: life });
}
function burst(x, y, color, count = 14, speed = 170) {
  for (let i = 0; i < count; i++) {
    const a = (Math.PI * 2 * i) / count + Math.random() * 0.35;
    const spd = speed * (0.4 + Math.random() * 0.8);
    addParticle(x, y, Math.cos(a) * spd, Math.sin(a) * spd, color, 2.5 + Math.random() * 3, 0.35 + Math.random() * 0.35);
  }
}
function addFloater(x, y, text, color, scale = 1) {
  floaters.push({ x, y, vy: -46, text, color, scale, life: 1.0, maxLife: 1.0 });
}

function resetTrackers(snap) {
  particles.length = 0;
  floaters.length = 0;
  afterimages.length = 0;
  prevBossHp = snap.boss.hp;
  bossHpLag = snap.boss.hp;
  prevParries = snap.parries;
  prevDodges = snap.perfectDodges;
  prevReactions = snap.reactions;
  prevTags = snap.tagSkills;
  prevBossFsm = snap.boss.fsm;
  shake = 0;
  flashAlpha = 0;
  bossRecoil = 0;
  heroLunge = 0;
  slashTimer = 0;
  autoCooldown = 0;
}

function inspectDiff(snap) {
  const bx = 675;
  const by = 278;
  const hx = 408;
  const hy = 296;

  if (snap.boss.hp < prevBossHp) {
    const dmg = Math.round(prevBossHp - snap.boss.hp);
    const big = dmg >= 90;
    addFloater(bx + (Math.random() - 0.5) * 34, by - 56, big ? `-${dmg}!` : `-${dmg}`, big ? '#fde047' : '#ffffff', big ? 1.4 : 1.05);
    bossRecoil = big ? 22 : 12;
    heroLunge = 38;
    slashTimer = 0.24;
    slashColor = snap.active.color;
    burst(bx - 18, by, snap.active.color, big ? 18 : 9, big ? 210 : 130);
    shake = Math.max(shake, big ? 10 : 4);
  }
  prevBossHp = snap.boss.hp;

  if (snap.parries > prevParries) {
    banner = { text: '★ PARRY CLASH!  -45 STAGGER', color: '#facc15', ttl: 1.8, big: true };
    flashColor = '#facc15';
    flashAlpha = 0.28;
    shake = 14;
    burst(540, 286, '#facc15', 26, 260);
  }
  prevParries = snap.parries;

  if (snap.perfectDodges > prevDodges) {
    banner = { text: 'PERFECT DODGE!  0.25× BULLET-TIME', color: '#67f2c4', ttl: 1.8, big: true };
    flashColor = '#67f2c4';
    flashAlpha = 0.22;
    for (let i = 0; i < 4; i++) {
      afterimages.push({ x: hx - i * 16, y: hy, color: '#67f2c4', life: 0.45 - i * 0.08, maxLife: 0.45 });
    }
  }
  prevDodges = snap.perfectDodges;

  if (snap.reactions > prevReactions) {
    const lastCue = snap.cues.slice().reverse().find((c) => c.startsWith('rx:'));
    const label = lastCue ? lastCue.slice(3).replace(/_/g, ' ').toUpperCase() : 'ELEMENTAL REACTION';
    banner = { text: `⚡ ${label}!`, color: '#fde047', ttl: 1.8, big: true };
    burst(bx, by, '#c084fc', 22, 230);
    shake = Math.max(shake, 9);
  }
  prevReactions = snap.reactions;

  if (snap.tagSkills > prevTags) {
    banner = { text: `TAG-IN BURST · ${snap.active.name.toUpperCase()}`, color: snap.active.color, ttl: 1.6, big: true };
    flashColor = snap.active.color;
    flashAlpha = 0.2;
    burst(hx, hy, snap.active.color, 18, 190);
  }
  prevTags = snap.tagSkills;

  if (snap.boss.fsm === 'groggy' && prevBossFsm !== 'groggy') {
    banner = { text: 'STAGGER BREAK · GROGGY (1.6× DMG)', color: '#facc15', ttl: 2.2, big: true };
    shake = 16;
    burst(bx, by, '#facc15', 30, 280);
  }
  prevBossFsm = snap.boss.fsm;
}

function commit(nextSnap) {
  current = nextSnap;
  inspectDiff(nextSnap);
  updateDom(nextSnap);
}

function runAutoPilot() {
  const s = current;
  if (s.boss.hp <= 0) {
    playing = false;
    return;
  }
  // Highest priority: showcase Parry Clash & Perfect Dodge!
  if (s.boss.fsm === 'parryable_ring') {
    commit(model.attack());
    return;
  }
  if (s.boss.fsm === 'windup_strike') {
    commit(model.dodge());
    return;
  }
  if (autoCooldown > 0) {
    autoCooldown--;
    commit(model.step(stepMs));
    return;
  }
  if (s.active.ultEnergy >= 100) {
    autoCooldown = 2;
    commit(model.ultimate());
    return;
  }
  if (s.active.tagEnergy >= 100) {
    autoCooldown = 1;
    commit(model.swap((s.activeSlot + 1) % 3));
    return;
  }
  // Alternate skill & swap when boss has 1 element to trigger reactions naturally
  if (s.boss.statuses.length === 1 && !s.boss.statuses.includes(s.active.element)) {
    autoCooldown = 1;
    commit(model.skill());
    return;
  }
  if (s.tick > 0 && s.tick % 9 === 0) {
    commit(model.swap((s.activeSlot + 1) % 3));
    commit(model.step(stepMs));
    return;
  }
  if (s.tick % 4 === 0) {
    autoCooldown = 1;
    commit(model.skill());
    return;
  }
  if (s.tick % 3 === 0) {
    commit(model.attack());
    return;
  }
  commit(model.step(stepMs));
}

function drawArena(timeSec, activeColor) {
  // Dramatic radial backdrop
  const bg = ctx.createRadialGradient(540, 290, 50, 540, 290, 560);
  bg.addColorStop(0, '#16263d');
  bg.addColorStop(1, '#070d18');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 960, 600);

  // Subtle floor perspective ellipse tinted by active element
  const glow = ctx.createRadialGradient(535, 345, 20, 535, 345, 360);
  glow.addColorStop(0, activeColor + '28');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.ellipse(535, 345, 360, 96, 0, 0, Math.PI * 2);
  ctx.fill();

  for (const [rx, ry, alpha] of [[340, 86, 0.24], [250, 62, 0.18], [150, 38, 0.14]]) {
    ctx.strokeStyle = `rgba(148, 197, 255, ${alpha})`;
    ctx.beginPath();
    ctx.ellipse(535, 345, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Bullet-time vignette + expanding cyan ripples
  if (current.timeScale < 1) {
    ctx.fillStyle = 'rgba(6, 182, 212, 0.16)';
    ctx.fillRect(0, 0, 960, 600);
    const rip = (timeSec * 220) % 420;
    ctx.strokeStyle = 'rgba(103, 242, 196, 0.45)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(408, 296, 60 + rip, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#67f2c4';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, 954, 594);
    ctx.lineWidth = 1;
  }
}

function drawUnit(x, y, color, opts = {}) {
  const { bob = 0, scale = 1, dead = false, isBoss = false, groggy = false } = opts;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Shadow
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.ellipse(0, 26, isBoss ? 36 : 22, isBoss ? 14 : 9, 0, 0, Math.PI * 2);
  ctx.fill();

  if (dead) {
    ctx.fillStyle = '#475569';
    ctx.fillRect(-24, 10, 48, 12);
    ctx.restore();
    return;
  }

  const tilt = groggy ? 0.24 : 0;
  ctx.rotate(tilt);

  if (isBoss) {
    // Imposing Sentinel silhouette
    ctx.fillStyle = groggy ? '#64748b' : '#311226';
    ctx.beginPath();
    ctx.moveTo(-26, -10 + bob);
    ctx.lineTo(0, -48 + bob);
    ctx.lineTo(26, -10 + bob);
    ctx.lineTo(32, 22);
    ctx.lineTo(-32, 22);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = groggy ? '#94a3b8' : '#fb7185';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Shoulder pauldrons
    for (const dir of [-1, 1]) {
      ctx.fillStyle = groggy ? '#475569' : '#4c1d3d';
      ctx.beginPath();
      ctx.moveTo(dir * 22, -16 + bob);
      ctx.lineTo(dir * 42, -26 + bob);
      ctx.lineTo(dir * 34, 4 + bob);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    // Core visor
    ctx.fillStyle = groggy ? '#94a3b8' : '#fde047';
    ctx.beginPath();
    ctx.arc(0, -20 + bob, 7, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Stylized agile party hero
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-14, -4 + bob);
    ctx.lineTo(14, -4 + bob);
    ctx.lineTo(19, 24);
    ctx.lineTo(-19, 24);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#07101b';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // Head & scarf ribbon
    ctx.fillStyle = '#e2f1ff';
    ctx.fillRect(-9, -24 + bob, 18, 19);
    ctx.fillStyle = color;
    ctx.fillRect(-9, -24 + bob, 18, 7);
    ctx.beginPath();
    ctx.moveTo(-9, -6 + bob);
    ctx.lineTo(-28, 4 + bob * 2);
    ctx.lineTo(-22, 12 + bob);
    ctx.closePath();
    ctx.fill();
    // Blade
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(15, 2 + bob);
    ctx.lineTo(36, -24 + bob);
    ctx.lineTo(40, -18 + bob);
    ctx.lineTo(18, 10 + bob);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawCanvas(timeSec, dtSec) {
  const sxOff = shake > 0.2 ? (Math.random() - 0.5) * shake : 0;
  const syOff = shake > 0.2 ? (Math.random() - 0.5) * shake : 0;

  ctx.save();
  ctx.translate(sxOff, syOff);

  drawArena(timeSec, current.active.color);

  const hx = 408 + heroLunge;
  const hy = 296;
  const bx = 675 + bossRecoil;
  const by = 278;

  // Dodge afterimages
  for (let i = afterimages.length - 1; i >= 0; i--) {
    const ai = afterimages[i];
    ai.life -= dtSec;
    if (ai.life <= 0) {
      afterimages.splice(i, 1);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = (ai.life / ai.maxLife) * 0.45;
    drawUnit(ai.x, ai.y, ai.color, { scale: 1.04 });
    ctx.restore();
  }

  // Boss telegraphs (shrinking timing rings!)
  const bFsm = current.boss.fsm;
  if (bFsm === 'parryable_ring') {
    const prog = Math.min(1, current.boss.timer / 600);
    const outer = 112 - prog * 40;
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(bx, by, outer, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(bx, by, 72, 0, Math.PI * 2);
    ctx.stroke();
    // Cross-flare
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(bx - 18, by - 2, 36, 4);
    ctx.fillRect(bx - 2, by - 18, 4, 36);
    ctx.font = '800 14px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#facc15';
    ctx.fillText('★ PARRY NOW [J]', bx, by - 118);
  } else if (bFsm === 'windup_strike') {
    const prog = Math.min(1, current.boss.timer / 500);
    const outer = 108 - prog * 38;
    ctx.strokeStyle = '#f87171';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(bx, by, outer, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = '800 14px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f87171';
    ctx.fillText('! DODGE NOW [K]', bx, by - 114);
  } else if (bFsm === 'groggy') {
    ctx.fillStyle = 'rgba(250, 204, 21, 0.14)';
    ctx.beginPath();
    ctx.arc(bx, by, 82, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '800 14px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fde047';
    ctx.fillText('GROGGY · 1.6× DMG', bx, by - 96);
  }

  // Orbiting Elemental Mark Orbs on Boss
  current.boss.statuses.forEach((st, idx) => {
    const ang = timeSec * 2.6 + (idx * Math.PI * 2) / Math.max(1, current.boss.statuses.length);
    const ox = bx + Math.cos(ang) * 74;
    const oy = by - 12 + Math.sin(ang) * 28;
    const col = ELEM_COLOR[st] ?? '#fde047';
    const orb = ctx.createRadialGradient(ox, oy, 2, ox, oy, 16);
    orb.addColorStop(0, '#ffffff');
    orb.addColorStop(0.4, col);
    orb.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = orb;
    ctx.beginPath();
    ctx.arc(ox, oy, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = col;
    ctx.fillText(st.toUpperCase(), ox, oy - 14);
  });

  // Hero & Boss actors
  if (current.active.barrier > 0) {
    ctx.strokeStyle = 'rgba(96, 165, 250, 0.65)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(hx, hy + 2, 42, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1;
  }
  drawUnit(hx, hy, current.active.color, {
    bob: Math.sin(timeSec * 5.2) * 3,
    scale: 1.15,
    dead: current.active.hp <= 0,
  });
  drawUnit(bx, by, '#fb7185', {
    bob: bFsm === 'groggy' ? 0 : Math.sin(timeSec * 3.1) * 4,
    scale: 1.38,
    dead: current.boss.hp <= 0,
    isBoss: true,
    groggy: bFsm === 'groggy',
  });

  // Elemental slash arc on attack
  if (slashTimer > 0) {
    const t = slashTimer / 0.24;
    ctx.save();
    ctx.translate(bx - 48, by + 6);
    ctx.rotate(-0.45);
    ctx.strokeStyle = slashColor;
    ctx.globalAlpha = t;
    ctx.lineWidth = 10 * t;
    ctx.beginPath();
    ctx.arc(0, 0, 88, -0.9, 0.9);
    ctx.stroke();
    ctx.restore();
  }

  // Labels beneath actors
  ctx.font = '700 11px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = current.active.color;
  ctx.fillText(`${current.active.name.toUpperCase()} · ${current.active.fsm.toUpperCase()}`, hx, hy + 52);
  ctx.fillStyle = '#fda4af';
  ctx.fillText(`${current.boss.name.toUpperCase()} [${bFsm.toUpperCase()}]`, bx, by + 62);

  // Particles
  for (let i = particles.length - 1; i >= 0; i--) {
    const pt = particles[i];
    pt.x += pt.vx * dtSec;
    pt.y += pt.vy * dtSec;
    pt.vx *= 0.93;
    pt.vy *= 0.93;
    pt.life -= dtSec;
    if (pt.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    const a = pt.life / pt.maxLife;
    ctx.globalAlpha = a;
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.size * a, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Floating numbers
  for (let i = floaters.length - 1; i >= 0; i--) {
    const f = floaters[i];
    f.y += f.vy * dtSec;
    f.vy *= 0.92;
    f.life -= dtSec;
    if (f.life <= 0) {
      floaters.splice(i, 1);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = Math.min(1, (f.life / f.maxLife) * 1.4);
    ctx.font = `800 ${Math.round(16 * f.scale)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#07101b';
    ctx.fillText(f.text, f.x + 1, f.y + 1);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
    ctx.restore();
  }

  ctx.restore();

  // Flash overlay on Parry / Dodge / Tag-In
  if (flashAlpha > 0) {
    ctx.fillStyle = flashColor;
    ctx.globalAlpha = flashAlpha;
    ctx.fillRect(0, 0, 960, 600);
    ctx.globalAlpha = 1;
  }

  // On-canvas Party Cards (left)
  for (const p of current.party) {
    const cy = 78 + p.slot * 96;
    const tagReady = p.tagEnergy >= 100;
    ctx.fillStyle = p.active ? 'rgba(20, 42, 63, 0.92)' : 'rgba(10, 20, 33, 0.86)';
    ctx.fillRect(24, cy, 198, 82);
    ctx.strokeStyle = p.active ? p.color : tagReady ? '#facc15' : '#264159';
    ctx.lineWidth = p.active || tagReady ? 2 : 1;
    ctx.strokeRect(24, cy, 198, 82);
    ctx.lineWidth = 1;

    ctx.textAlign = 'left';
    ctx.font = '700 14px system-ui, sans-serif';
    ctx.fillStyle = p.active ? p.color : '#e2eef8';
    ctx.fillText(`${p.slot + 1} · ${p.name}${p.awakening ? ' A' + p.awakening : ''}`, 36, cy + 24);
    ctx.textAlign = 'right';
    ctx.font = '700 10px ui-monospace, monospace';
    ctx.fillStyle = tagReady ? '#fde047' : p.color;
    ctx.fillText(tagReady ? 'TAG-IN!' : p.element.toUpperCase(), 210, cy + 24);

    // HP bar
    ctx.fillStyle = '#07101b';
    ctx.fillRect(36, cy + 36, 174, 7);
    ctx.fillStyle = '#67f2c4';
    ctx.fillRect(36, cy + 36, 174 * Math.max(0, p.hp / p.maxHp), 7);
    // Tag energy bar
    ctx.fillStyle = '#07101b';
    ctx.fillRect(36, cy + 50, 174, 6);
    ctx.fillStyle = tagReady ? '#fef08a' : '#f59e0b';
    ctx.fillRect(36, cy + 50, 174 * Math.max(0, p.tagEnergy / 100), 6);
    ctx.textAlign = 'left';
    ctx.font = '600 10px ui-monospace, monospace';
    ctx.fillStyle = '#8da9c2';
    ctx.fillText(`TAG ${Math.round(p.tagEnergy)}  ·  ULT ${Math.round(p.ultEnergy)}`, 36, cy + 72);
  }

  // Top-right Boss HP bar with white damage-drain lag + segmented stagger bar
  ctx.fillStyle = 'rgba(7, 14, 24, 0.85)';
  ctx.fillRect(280, 18, 654, 62);
  ctx.strokeStyle = '#264159';
  ctx.strokeRect(280, 18, 654, 62);
  ctx.textAlign = 'left';
  ctx.font = '700 14px system-ui, sans-serif';
  ctx.fillStyle = '#fda4af';
  ctx.fillText(current.boss.name, 298, 38);
  ctx.textAlign = 'right';
  ctx.font = '600 12px ui-monospace, monospace';
  ctx.fillStyle = '#e2eef8';
  ctx.fillText(`${current.boss.hp} / ${current.boss.maxHp} HP   ·   STAGGER ${Math.round(current.boss.stagger)}`, 918, 38);

  const barX = 298;
  const barW = 620;
  ctx.fillStyle = '#18101c';
  ctx.fillRect(barX, 46, barW, 11);
  // White lag drain bar
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.fillRect(barX, 46, barW * Math.max(0, bossHpLag / current.boss.maxHp), 11);
  // Live HP bar
  ctx.fillStyle = '#fb7185';
  ctx.fillRect(barX, 46, barW * Math.max(0, current.boss.hp / current.boss.maxHp), 11);
  // Stagger bar
  ctx.fillStyle = '#1a1a24';
  ctx.fillRect(barX, 62, barW, 7);
  ctx.fillStyle = bFsm === 'groggy' ? '#94a3b8' : '#facc15';
  ctx.fillRect(barX, 62, barW * Math.max(0, current.boss.stagger / current.boss.maxStagger), 7);

  // Center dynamic callout banner
  if (banner.ttl > 0) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, banner.ttl * 1.2);
    ctx.font = banner.big ? '800 16px ui-monospace, monospace' : '700 11px ui-monospace, monospace';
    const bw = ctx.measureText(banner.text).width + 32;
    const byPos = banner.big ? 116 : 96;
    ctx.fillStyle = 'rgba(8, 16, 28, 0.9)';
    ctx.fillRect(560 - bw / 2, byPos, bw, banner.big ? 34 : 24);
    ctx.strokeStyle = banner.color;
    ctx.lineWidth = banner.big ? 2 : 1;
    ctx.strokeRect(560 - bw / 2, byPos, bw, banner.big ? 34 : 24);
    ctx.textAlign = 'center';
    ctx.fillStyle = banner.color;
    ctx.fillText(banner.text, 560, byPos + (banner.big ? 22 : 16));
    ctx.restore();
  }

  // Bottom 3-gauge strip
  ctx.fillStyle = 'rgba(7, 14, 24, 0.88)';
  ctx.fillRect(24, 472, 912, 104);
  ctx.strokeStyle = '#264159';
  ctx.strokeRect(24, 472, 912, 104);
  const gauges = [
    ['BURST GAUGE', current.active.burstGauge, '#c084fc', 48, 'Heavy Burst at 100'],
    ['TAG ENERGY (SWAP)', current.active.tagEnergy, '#facc15', 348, 'Tag-In/Out at 100'],
    ['ULTIMATE [R]', current.active.ultEnergy, '#67f2c4', 648, 'Massive Burst at 100'],
  ];
  for (const [label, val, col, gx, sub] of gauges) {
    const ready = val >= 100;
    ctx.textAlign = 'left';
    ctx.font = '700 11px ui-monospace, monospace';
    ctx.fillStyle = ready ? '#fef08a' : col;
    ctx.fillText(ready ? `${label} · READY!` : label, gx, 498);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#e2eef8';
    ctx.fillText(`${Math.round(val)}/100`, gx + 264, 498);
    ctx.fillStyle = '#09121d';
    ctx.fillRect(gx, 508, 264, 15);
    ctx.fillStyle = ready ? '#fef08a' : col;
    ctx.fillRect(gx + 1, 509, 262 * Math.max(0, Math.min(1, val / 100)), 13);
    ctx.textAlign = 'left';
    ctx.font = '500 10px ui-monospace, monospace';
    ctx.fillStyle = '#7fa0bc';
    ctx.fillText(sub, gx, 540);
  }
  ctx.textAlign = 'center';
  ctx.font = '600 11px ui-monospace, monospace';
  ctx.fillStyle = autoPilot && playing ? '#fde047' : '#8da9c2';
  ctx.fillText(
    `PARRIES ${current.parries}   ·   PERFECT DODGES ${current.perfectDodges}   ·   REACTIONS ${current.reactions}   ·   TAG-INS ${current.tagSkills}   ·   ${autoPilot && playing ? 'AUTO-PILOT ON' : playing ? 'MANUAL LIVE' : 'PAUSED'}`,
    480,
    564,
  );
}

function updateDom(s) {
  const mode = $('mode');
  mode.textContent = s.boss.hp <= 0 ? 'Boss cleared' : s.timeScale < 1 ? 'Bullet-time 0.25×' : playing ? (autoPilot ? 'Live · Auto' : 'Live · Manual') : 'Paused';
  mode.className = 'pill' + (s.timeScale < 1 ? ' is-bullet' : playing ? ' is-live' : '');

  $('active').textContent = `${s.active.name} · ${s.active.fsm}`;
  $('boss').textContent = `${s.boss.hp} HP / S ${Math.round(s.boss.stagger)}`;
  $('gauges').textContent = `${Math.round(s.active.burstGauge)} / ${Math.round(s.active.tagEnergy)} / ${Math.round(s.active.ultEnergy)}`;
  $('combat').textContent = `${s.timeScale}× · P${s.parries} D${s.perfectDodges} R${s.reactions}`;
  $('gacha').textContent = `${s.gacha.pityCount}/80 · ${s.gacha.fiveStars}★5${s.gacha.isGuaranteedPickup ? ' (GUAR)' : ''}`;
  $('pityBar').style.width = `${Math.min(100, (s.gacha.pityCount / 80) * 100)}%`;

  const chips = $('pullChips');
  chips.replaceChildren(
    ...(s.gacha.lastPulls.length > 0
      ? s.gacha.lastPulls.slice(-6).map((raw) => {
          const [tier, id] = raw.split(':');
          const el = document.createElement('span');
          el.className = 'pull-chip' + (tier === '5★' ? ' tier-5' : tier === '4★' ? ' tier-4' : '');
          el.textContent = `${tier} ${id.replace(/_/g, ' ')}`;
          return el;
        })
      : [Object.assign(document.createElement('span'), { className: 'pull-chip', textContent: 'No pulls yet' })]),
  );

  $('hash').textContent = s.hash.slice(0, 12);
  $('notice').textContent = s.notice || s.log.at(-1) || '';
  $('ult').disabled = s.active.ultEnergy < 100 || s.boss.hp <= 0;
  $('play').textContent = playing ? 'Pause' : 'Run';
  const apBtn = $('autopilot');
  apBtn.textContent = autoPilot ? 'Auto-Pilot: ON' : 'Auto-Pilot: OFF';
  apBtn.classList.toggle('is-on', autoPilot);

  const key = s.log.join('\n');
  if (key !== lastLogKey) {
    lastLogKey = key;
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
  commit(fn());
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
    commit(model.step(stepMs));
  };
  $('attack').onclick = () => manualAction(() => model.attack());
  $('skill').onclick = () => manualAction(() => model.skill());
  $('dodge').onclick = () => manualAction(() => model.dodge());
  $('ult').onclick = () => manualAction(() => model.ultimate());
  $('swap1').onclick = () => manualAction(() => model.swap(0));
  $('swap2').onclick = () => manualAction(() => model.swap(1));
  $('swap3').onclick = () => manualAction(() => model.swap(2));
  $('pull1').onclick = () => manualAction(() => model.pull(1));
  $('pull10').onclick = () => manualAction(() => model.pull(10));
  $('save').onclick = () => {
    pause();
    saved = model.save();
    $('load').disabled = false;
    $('notice').textContent = `Checkpoint saved · pity ${saved.gacha.pity.featured_banner.pityCount} · hash ${current.hash.slice(0, 10)}`;
  };
  $('load').onclick = () => {
    if (!saved) return;
    pause();
    model = makeTagAction(saved);
    current = model.inspect();
    resetTrackers(current);
    updateDom(current);
    $('notice').textContent = `Checkpoint resumed · hash ${current.hash.slice(0, 10)}`;
  };
  $('reset').onclick = () => {
    model = makeTagAction();
    current = model.inspect();
    resetTrackers(current);
    autoPilot = true;
    playing = true;
    lastNow = performance.now();
    updateDom(current);
  };
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const id = {
      j: 'attack', e: 'skill', k: 'dodge', Shift: 'dodge', r: 'ult',
      '1': 'swap1', '2': 'swap2', '3': 'swap3', ' ': 'play',
    }[e.key] ?? { j: 'attack', e: 'skill', k: 'dodge', r: 'ult' }[e.key.toLowerCase()];
    if (id && !$(id).disabled) {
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
      if (autoPilot) runAutoPilot();
      else commit(model.step(stepMs));
      lag -= stepMs;
    }
  }
  lastNow = now;

  shake = Math.max(0, shake - dtSec * 36);
  flashAlpha = Math.max(0, flashAlpha - dtSec * 1.1);
  bossRecoil = Math.max(0, bossRecoil - dtSec * 70);
  heroLunge = Math.max(0, heroLunge - dtSec * 110);
  slashTimer = Math.max(0, slashTimer - dtSec);
  banner.ttl = Math.max(0, banner.ttl - dtSec);
  bossHpLag = bossHpLag > current.boss.hp ? Math.max(current.boss.hp, bossHpLag - dtSec * 220) : current.boss.hp;

  drawCanvas(now / 1000, dtSec);
  requestAnimationFrame(loop);
}

bindControls();
resetTrackers(current);
updateDom(current);
window.sample = { inspect: () => model.inspect(), pause };
requestAnimationFrame(loop);
