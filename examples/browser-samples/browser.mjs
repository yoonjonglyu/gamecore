// Run against an installed Chromium-family browser using an isolated, temporary profile.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir, cpus, totalmem, release, platform } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { serve } from './serve.mjs';


const executable = process.env.BROWSER_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = await mkdtemp(join(tmpdir(), 'core-samples-'));
const { server, url } = await serve();
const child = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-extensions', '--enable-precise-memory-info',
  '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--window-size=1280,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let launchError;
child.on('error', error => { launchError = error; });
const exited = new Promise(resolve => child.once('close', resolve));
let socket, send;
try {
  let port;
  for (let i=0;i<150;i++) {
    if (launchError) throw launchError;
    try { port = Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]); } catch {}
    if (port) break;
    await delay(100);
  }
  assert(port,'Chromium failed to start. Set BROWSER_BIN.');
  const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((ok,fail) => { socket.onopen=ok; socket.onerror=fail; });
  let id = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') console.error(m.params.exceptionDetails.exception?.description);
  };
  socket.onclose = () => { for (const resolve of pending.values()) resolve({error:{message:'Browser disconnected'}}); };
  send = (method,params={}) => new Promise((ok,fail) => {
    const key = ++id;
    const timer = setTimeout(() => { pending.delete(key); fail(Error(method+' timeout')); },180000);
    pending.set(key,m => { clearTimeout(timer); if(m.error) fail(Error(m.error.message)); else ok(m.result); });
    socket.send(JSON.stringify({id:key,method,params}));
  });
  async function evaluate(expression) {
    const r = await send('Runtime.evaluate',{ expression, awaitPromise:true, returnByValue:true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});
  async function open(route){
    await send('Page.navigate',{url:url+route});
    for(let i=0;i<120;i++){if(await evaluate("location.pathname === '/"+route+"' && Boolean(window.sample)"))return;await delay(100)}
    throw Error(await evaluate('document.body.innerText'));
  }
  const click=id=>evaluate("document.getElementById('"+id+"').click(); sample.inspect()");
  const screenshot=async suffix=>{if(process.argv[2]){await delay(160);const photo=await send('Page.captureScreenshot',{format:'png',fromSurface:true});await writeFile(process.argv[2]+'-'+suffix+'.png',Buffer.from(photo.data,'base64'))}};
  await open('dungeon');assert.equal((await click('equip')).attack,35);
  const moved=await click('east');assert.deepEqual(moved.hero,[2,1]);
  await click('save');const ended=await click('end');
  assert.equal((await click('load')).hash,moved.hash);
  assert.equal((await click('end')).hash,ended.hash);
  assert.equal((await click('east')).ap,2);
  assert.equal((await click('skill')).enemyHp,5);
  await screenshot('rune-vault');
  assert.equal((await click('end')).hp,107);
  const win=await click('attack-btn');assert.equal(win.state,'Vault cleared');assert.equal(win.gold,10);assert.equal(win.level,2);
  await open('arena');assert((await click('step')).matched);assert((await click('step')).matched);
  assert(!(await click('step')).matched);assert(!(await click('step')).matched);
  await screenshot('authority-lab');
  const final=await click('step');assert(final.matched&&final.rollback);assert.equal(final.replayed,1);assert.equal(final.cues,1);
  await screenshot('authority-reconciled');
  await open('net-sync');
  await click('moveA');await click('moveB');await click('step');
  await click('lossy');await click('moveA');await click('strikeA');await click('step');
  const netSynced=await click('flush');
  assert(netSynced.matched,'Net Sync Lab browser flush did not converge');
  await screenshot('net-sync');
  await open('rift');
  const riftStart = await evaluate('({tick:sample.inspect().tick,hp:sample.inspect().hero.hp,mode:document.getElementById("mode").textContent})');
  let riftNow = riftStart;
  for(let i=0;i<30;i++){await delay(100);riftNow=await evaluate('({tick:sample.inspect().tick,hp:sample.inspect().hero.hp,mode:document.getElementById("mode").textContent})');if(riftNow.tick>riftStart.tick)break;}
  assert(riftNow.tick > riftStart.tick, 'Rift Crypt live auto-pilot did not advance: '+JSON.stringify({riftStart,riftNow}));
  await click('barrier');await click('east');await click('cleave');await click('fireball');
  for(let i=0;i<16;i++){const cur=await evaluate('sample.inspect()');if(cur.lootDropped>0)break;await click('cleave');await click('fireball');}
  await click('cleave');await click('fireball');
  await screenshot('rift-crypt');
  const dbSaved=await click('save');
  await click('step');
  assert.equal((await click('load')).hash,dbSaved.hash);
  const dbLoot=await click('loot');
  assert(dbLoot.equippedCount>=1,'Rift Crypt browser loot did not equip');
  await open('tag-action');
  const taStart = await evaluate('({tick:sample.inspect().tick,bossHp:sample.inspect().boss.hp,mode:document.getElementById("mode").textContent})');
  let taNow = taStart;
  for(let i=0;i<30;i++){await delay(100);taNow=await evaluate('({tick:sample.inspect().tick,bossHp:sample.inspect().boss.hp,mode:document.getElementById("mode").textContent})');if(taNow.tick>taStart.tick)break;}
  assert(taNow.tick > taStart.tick, 'Tag Action live auto-pilot did not advance: '+JSON.stringify({taStart,taNow}));
  await evaluate('sample.pause(); true');
  await click('skill');await click('swap2');await click('skill');
  await click('pull10');
  for(let i=0;i<24;i++){const cur=await evaluate('sample.inspect()');if(cur.boss.fsm==='parryable_ring'||cur.boss.fsm==='windup_strike')break;await click('step');}
  await screenshot('tag-action');
  const taSaved=await click('save');
  await click('step');
  assert.equal((await click('load')).hash,taSaved.hash);
  for(const route of ['arena','dungeon','net-sync','rift','tag-action']){
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await open(route);
    assert(await evaluate('document.documentElement.scrollWidth <= innerWidth+1'));
  }
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});
  await open('dungeon');
  async function nav(route,flag){
    assert.equal(await evaluate("document.querySelectorAll('.sample-nav a').length"),6);
    await evaluate("document.querySelector('.sample-nav a[href=\"/"+route+"\"]').click(); true");
    for(let i=0;i<120;i++){if(await evaluate("location.pathname === '/"+route+"' && Boolean(window."+flag+")"))return;await delay(100)}
    throw Error('Navigation did not load '+route);
  }
  await nav('arena','sample'); await nav('relay-yard','yard'); await nav('net-sync','sample'); await nav('rift','sample'); await nav('tag-action','sample'); await nav('dungeon','sample');
  await screenshot('linked-rune-vault');
  console.log('Edge browser controls, save/replay, matching hashes, 390px layout and six-way navigation passed');
  console.log(JSON.stringify({win,final},null,2));
} finally {
  server.close();
  if (socket?.readyState === 1 && send) {
    socket.send(JSON.stringify({id:999999,method:'Browser.close'}));
    socket.close();
  }
  if (await Promise.race([exited.then(()=>true),delay(2500).then(()=>false)]) === false) child.kill();
  await exited;
  // Only the fresh mkdtemp profile belongs to this process.
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250}).catch(e=>console.warn(e.message));
}
