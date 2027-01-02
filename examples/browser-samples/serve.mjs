import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {realpathSync} from 'node:fs';
export async function serve(port=0,home="dungeon.html"){
 const routes=new Map([['/',home],['/dungeon','dungeon.html'],['/arena','arena.html'],['/net-sync','netsync.html'],['/rift','rift.html'],['/tag-action','tagaction.html'],['/ui.mjs','ui.mjs'],['/dungeon.mjs','dungeon.mjs'],['/arena.mjs','arena.mjs'],['/netsync.mjs','netsync.mjs'],['/rift.mjs','rift.mjs'],['/rift-view.mjs','rift-view.mjs'],['/tagaction.mjs','tagaction.mjs'],['/tagaction-view.mjs','tagaction-view.mjs'],['/sample.css','sample.css'],['/relay-yard','../verification-3d/index.html'],['/world.mjs','../verification-3d/world.mjs'],['/app.mjs','../verification-3d/app.mjs'],['/renderer.mjs','../verification-3d/renderer.mjs']]);
 const server=createServer(async(req,res)=>{
  const path=req.url.split('?')[0],file=routes.get(path);
  const built=/^\/dist\/(index|chunk-[a-zA-Z0-9_-]+)\.js$/.test(path);
  if(req.method!=='GET'||(!file&&!built)||req.headers.host!=='127.0.0.1:'+server.address().port){res.writeHead(404).end();return}
  try{
   const url=new URL(built?'../..'+path:'./'+file,import.meta.url),bytes=await readFile(fileURLToPath(url));
   res.writeHead(200,{'Content-Type':built||file.endsWith('.mjs')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).end(bytes);
  }catch{res.writeHead(404).end('Missing build. Run pnpm run build from the repository.')}
 });
 await new Promise((ok,fail)=>server.once('error',fail).listen(port,'127.0.0.1',ok));
 return {server,url:'http://127.0.0.1:'+server.address().port+'/'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
 const {url}=await serve(Number(process.argv[2]??4174));
 console.log('Rune Vault: '+url+'dungeon\nAuthority Lab: '+url+'arena\nRelay Yard: '+url+'relay-yard\nNet Sync Lab: '+url+'net-sync\nRift Crypt: '+url+'rift\nTag Action Trial: '+url+'tag-action\n(Ctrl+C to stop)');
}
