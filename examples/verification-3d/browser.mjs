// Run against an installed Chromium-family browser using an isolated, temporary profile.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir, cpus, totalmem, release, platform } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { serve } from './serve.mjs';
import { verify } from './world.mjs';

const executable = process.env.BROWSER_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = await mkdtemp(join(tmpdir(), 'relay-yard-'));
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
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:url+'?paused'});
  for (let i=0;i<120;i++) {
    await delay(100);
    if (await evaluate('Boolean(window.yard)')) break;
  }
  if (!await evaluate('Boolean(window.yard)')) throw Error(await evaluate('document.body.innerText'));
  const device = { platform:platform(), release:release(), cpu:cpus()[0].model,
    memoryGiB:totalmem()/1073741824, node:process.version, browser:(await send('Browser.getVersion')).product,
    ...await evaluate('yard.info') };
  console.log(device);
  const click = id => evaluate("document.getElementById('" + id + "').click(); yard.inspect()");
  const key = type => send('Input.dispatchKeyEvent',{type,code:'KeyD',key:'d',windowsVirtualKeyCode:68});
  const start = await evaluate('yard.inspect()');
  await key('keyDown');
  const first = await click('step');
  assert(first.manual && first.position[0] > start.position[0]);
  assert.notDeepEqual(first.camera,start.camera);
  assert.equal(first.clip,'walk');
  for(let i=0;i<5;i++) await click('step');
  const saved=await click('save');
  assert.notEqual(first.phase,saved.phase);
  const next=await click('step');
  for(let i=0;i<10;i++) await click('step');
  const collision=await evaluate('yard.inspect()');
  assert(collision.hits>0 && collision.position[0]===-1.12 && collision.clip==='bump');
  await key('keyUp');
  assert.deepEqual((await click('view')).camera,[0,0]);
  await click('view');
  assert.deepEqual(await click('load'),saved);
  await key('keyDown');
  assert.deepEqual(await click('step'),next);
  await key('keyUp');
  await click('reset');
  for(let i=0;i<5;i++) await click('step');
  await delay(160);
  const image = await send('Page.captureScreenshot',{format:'png',fromSurface:true});
  if (process.argv[2]) await writeFile(process.argv[2]+'.png',Buffer.from(image.data,'base64'));
  console.log('Movement, camera, animation, collision and save/resume passed');
  const browser = await evaluate("yard.measure('trace')");
  console.log('Browser trace',browser);
  const node = verify();
  assert.deepEqual(node,browser);
  assert.deepEqual(node, JSON.parse(await readFile(new URL('./trace.json',import.meta.url),'utf8')));
  console.log('Node and browser traces agree');
  const samples = await evaluate("yard.measure('profile')");
  const summary = samples.map(({count,rows}) => {
    const result={count};
    for (const column of Object.keys(rows[0])) {
      const values=rows.map(row=>row[column]).sort((a,b)=>a-b);
      result[column]=values[0]===null ? null : +values[Math.floor(values.length/2)].toFixed(2);
    }
    return result;
  });
  console.table(summary);
  const report = {device,start,first,saved,next,collision,browser,node,summary,samples};
  if (process.argv[2]) await writeFile(process.argv[2]+'.json',JSON.stringify(report,null,2)+'\n');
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
