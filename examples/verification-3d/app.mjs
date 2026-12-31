import { makeWorld, stepMs, scripted, runTick, restore, capture, sample, hits, check, verify } from './world.mjs';
import { createRenderer } from './renderer.mjs';

const byId = id => document.getElementById(id);
const renderer = createRenderer(document.querySelector('canvas'));
const keys = new Map([['KeyD',1],['KeyS',2],['KeyA',3],['KeyW',4],
  ['ArrowRight',1],['ArrowDown',2],['ArrowLeft',3],['ArrowUp',4]]);
let world, previous, current, playing, manual, direction, lag, last, follow = true, busy = false, telemetry;
const storageKey = 'ryuis.relay-yard.v1';

function init(saved) {
  world = saved ? restore(saved.checkpoint) : makeWorld();
  manual = saved?.manual ?? false;
  direction = 0;
  playing = !saved && !new URLSearchParams(location.search).has('paused');
  lag = 0;
  last = performance.now();
  previous = undefined;
  current = capture(world);
  draw(1);
}

function draw(alpha) {
  const frame = sample(previous, current, alpha);
  const hero = frame[0];
  const rendered = renderer.draw(frame, follow);
  telemetry = { ...rendered, tick: current.tick, hash: current.stateHash, hits: hits(world),
    position: hero.position, clip: hero.animation.clip, playing, manual };
  byId('tick').textContent = String(current.tick).padStart(6, '0');
  byId('pos').textContent = [hero.position[0], hero.position[2]].map(n => n.toFixed(2)).join(' / ');
  byId('clip').textContent = hero.animation.clip + ' / ' + rendered.phase.toFixed(2);
  byId('hits').textContent = hits(world);
  byId('hash').textContent = current.stateHash.slice(0,12);
  byId('camera').textContent = follow ? 'Follow' : 'Overview';
  byId('play').textContent = playing ? 'Pause' : 'Run';
  byId('mode').textContent = (playing ? 'Live' : 'Paused') + ' / ' + (manual ? 'Manual' : 'Scripted');
}

function tick() {
  runTick(world, manual ? direction : scripted(world.session.tick + 1));
  previous = current;
  current = capture(world);
}
function loop(now) {
  if (playing && !busy) {
    lag += Math.min(250, Math.max(0, now - last));
    while (lag >= stepMs) { tick(); lag -= stepMs; }
    draw(lag / stepMs);
  }
  last = now;
  requestAnimationFrame(loop);
}
function pause() {
  playing = false;
  previous = undefined;
  lag = 0;
  draw(1);
}
function bind(id, fn) {
  byId(id).onclick = () => {
    if (busy) return;
    try { fn(); } catch (error) { byId('notice').textContent = String(error); throw error; }
  };
}
bind('play', () => { if (playing) pause(); else { last = performance.now(); playing = true; draw(1); } });
bind('step', () => { pause(); tick(); draw(1); previous = undefined; });
bind('save', () => {
  pause();
  sessionStorage.setItem(storageKey, JSON.stringify({ checkpoint: world.session.captureCheckpoint(), manual }));
  byId('notice').textContent = 'Saved tick ' + current.tick + ' in this tab.';
});
bind('load', () => {
  const saved = sessionStorage.getItem(storageKey);
  check(saved, 'Save a checkpoint first.');
  init(JSON.parse(saved));
  byId('notice').textContent = 'Restored tick ' + current.tick + '. Press Run or Step.';
});
bind('view', () => { follow = !follow; draw(playing ? lag / stepMs : 1); });
bind('reset', () => { init(); byId('notice').textContent = 'Script reset.'; });
addEventListener('keydown', event => {
  if (busy) return;
  if (event.code === 'Space' && !event.repeat) { event.preventDefault(); byId('play').click(); }
  if (keys.has(event.code)) { event.preventDefault(); manual = true; direction = keys.get(event.code); }
});
addEventListener('keyup', e => { if (keys.get(e.code) === direction) direction = 0; });
addEventListener('blur', () => { direction = 0; });

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
async function profile() {
  const result = [];
  for (const count of [100, 1000, 10000]) {
    const fixture = makeWorld(count);
    let prior = capture(fixture);
    const rows = [];
    await nextFrame();
    for (let i = 0; i < 9; i++) {
      byId('notice').textContent = 'Profiling ' + count + ' objects / ' + (i+1) + ' of 9';
      const a = performance.now();
      runTick(fixture, 1);
      const b = performance.now();
      const snap = capture(fixture);
      const c = performance.now();
      const frame = sample(prior, snap, 0.5);
      const d = performance.now();
      const { boxes } = renderer.draw(frame, false);
      const e = performance.now();
      renderer.sync();
      const f = performance.now();
      check(frame.length === count, 'Projection omitted objects');
      prior = snap;
      await nextFrame();
      if (i >= 2) rows.push({
        frame: performance.now()-a,
        tick: b-a, capture: c-b, sample: d-c, draw: e-d, sync: f-e, total: f-a,
        heapMiB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null, boxes,
      });
    }
    result.push({ count, rows });
  }
  return result;
}

async function measure(kind) {
  check(!busy, 'Already measuring');
  busy = true;
  pause();
  byId('notice').textContent = 'Running ' + kind + '...';
  try {
    await nextFrame();
    const result = kind === 'trace' ? verify() : await profile();
    byId('report').textContent = JSON.stringify(result, null, 2);
    byId('notice').textContent = kind + ' complete. Results below.';
    return result;
  } catch (error) {
    byId('notice').textContent = String(error);
    throw error;
  } finally { busy = false; last = performance.now(); draw(1); }
}
bind('test', () => measure('trace'));
bind('bench', () => measure('profile'));
init();
requestAnimationFrame(loop);
window.yard = { inspect: () => telemetry, measure, info: renderer.info };
