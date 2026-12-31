// Canvas / DOM are intentionally example-only; no runtime dependency beyond GameCore.
import {makeDungeon,tiles} from './dungeon.mjs';
import {makeArena} from './arena.mjs';
const $=id=>document.getElementById(id),canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d');
const colors={bg:'#0a131f',line:'#294057',floor:'#162b3d',mint:'#67f2c4',amber:'#f5a75c',sky:'#80b9e6',muted:'#7896b2',white:'#e6f2ff'};
function rect(x,y,w,h,c,stroke){ctx.fillStyle=c;ctx.fillRect(x,y,w,h);if(stroke){ctx.strokeStyle=stroke;ctx.strokeRect(x+.5,y+.5,w-1,h-1)}}
function text(s,x,y,color=colors.white,size=16,align='left',weight=600){ctx.textAlign=align;ctx.fillStyle=color;ctx.font=weight+' '+size+'px '+(weight===400?'ui-monospace, monospace':'system-ui, sans-serif');ctx.fillText(String(s),x,y)}
function path(points,fill,stroke){ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath();ctx.fillStyle=fill;ctx.fill();if(stroke){ctx.strokeStyle=stroke;ctx.stroke()}}
function bar(x,y,w,h,v,max,color){rect(x,y,w,h,'#0d1b28','#294057');rect(x+1,y+1,(w-2)*Math.max(0,Math.min(1,v/max)),h-2,color)}
function base(){rect(0,0,960,600,colors.bg);for(let x=0;x<960;x+=30){ctx.strokeStyle='#13212e';ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,600);ctx.stroke()}for(let y=0;y<600;y+=30){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(960,y);ctx.stroke()}}
function unit(x,y,c,dead=false){
 ctx.fillStyle='#06101c99';ctx.beginPath();ctx.ellipse(x,y+18,22,10,0,0,Math.PI*2);ctx.fill();
 if(dead){path([[x-8,y-4],[x+8,y-4],[x+18,y+8],[x-18,y+8]],'#81513e');return}
 path([[x-15,y-3],[x+15,y-3],[x+18,y+18],[x-18,y+18]],c,'#0a131f');rect(x-9,y-21,18,19,c,'#112338');rect(x-7,y-15,4,4,'#0a131f');rect(x+3,y-15,4,4,'#0a131f');
 path([[x+17,y+2],[x+22,y-16],[x+27,y-20],[x+28,y-10],[x+19,y+5]],'#d7e7f6','#172b3a');
}
function drawDungeon(s){
 base();
 text('NORTH CORRIDOR',42,57,colors.mint,15,'left',400);text('9 × 6 GRID   /   TURN '+s.round,918,57,colors.muted,14,'right',400);
 const size=78, ox=129,oy=112;
 for(let y=0;y<tiles.length;y++)for(let x=0;x<tiles[0].length;x++){
  const px=ox+x*size,py=oy+y*size;
  if(tiles[y][x]==='#'){rect(px,py,size,size,'#263b51','#35536a');rect(px+3,py+4,size-6,size-17,'#3a5066','#49647c');rect(px+5,py+size-14,size-10,7,'#111f31')}
  else{rect(px,py,size,size,(x+y)%2?'#172b3e':'#1a3044','#29445a');rect(px+5,py+5,size-10,size-10,'#182d41','#223c50')}
  if(tiles[y][x]==='.'&&Math.abs(x-s.hero[0])+Math.abs(y-s.hero[1])===1&&s.ap>0&&s.state==='Exploring'){
   ctx.strokeStyle='#67f2c455';ctx.lineWidth=2;ctx.strokeRect(px+5,py+5,size-10,size-10);ctx.lineWidth=1;
  }
 }
 const a=([x,y])=>[ox+x*size+size/2,oy+y*size+size/2];
 const [ex,ey]=a(s.enemy),[hx,hy]=a(s.hero);unit(ex,ey,colors.amber,s.enemyHp<=0);unit(hx,hy,colors.mint,s.hp<=0);
 bar(hx-23,hy-31,46,5,s.hp,s.maxHp,colors.mint);bar(ex-23,ey-31,46,5,s.enemyHp,s.enemyMax,colors.amber);
 text(s.hp?'GUIDE':'DOWN',hx,hy+34,colors.mint,11,'center',400);text(s.enemyHp?'SCOUT':'LOOT',ex,ey+34,colors.amber,11,'center',400);
 text('01  /  GRID COLLISION',42,585,colors.muted,12,'left',400);text(s.state.toUpperCase(),918,585,s.state==='Vault cleared'?colors.mint:colors.white,12,'right',400);
 if(s.state!=='Exploring'){rect(230,68,500,60,'#0c2231','#36546a');text(s.state==='Vault cleared'?'VAULT CLEARED  ·  +10 GOLD':'DEFEAT  ·  RESET TO RETRY',480,106,s.state==='Vault cleared'?colors.mint:colors.amber,23,'center')}
}
function drawArena(s){
 base();text('SIMULATED AUTHORITY',40,48,colors.mint,14,'left',400);text('REPLAY PROTOCOL / 05 EVENTS',920,48,colors.muted,13,'right',400);
 for(const [i,side] of ['server','client'].entries()){
  const y=77+i*230,row=s[side],c=i?colors.sky:colors.mint;
  rect(39,y,882,200,'#101f30','#294057');text(side.toUpperCase(),65,y+35,c,18);text('TICK '+String(row.tick).padStart(2,'0'),895,y+35,colors.muted,13,'right',400);
  const x0=136,laneY=y+60;
  for(let x=0;x<6;x++){rect(x0+x*112,laneY,112,76,x%2?'#1c3448':'#192f42','#29475c');text(x,x0+x*112+56,laneY+66,colors.muted,11,'center',400)}
  unit(x0+row.position[0]*112+56,laneY+36,c);unit(x0+4*112+56,laneY+36,colors.amber);
  bar(65,y+160,250,9,row.hp,row.maxHp,c);text('DUELIST  '+row.hp+' / '+row.maxHp,65,y+186,c,13,'left',400);
  bar(650,y+160,245,9,row.bossHp,row.bossMax,colors.amber);text('BOT  '+row.bossHp+' / '+row.bossMax,895,y+186,colors.amber,13,'right',400);
  text(row.hash.slice(0,12),480,y+177,colors.white,14,'center',400);
 }
 const names=['EQUIP','MOVE','DELAY','PREDICT','REPLAY'];
 for(let i=0;i<5;i++){let x=54+i*176;rect(x,551,155,35,i<s.phase?'#214b4b':'#152638','#29445a');text(names[i],x+77,573,i<s.phase?colors.mint:colors.muted,12,'center',400)}
}
function put(id,v){$(id).textContent=v}
function logs(s){$('log').replaceChildren(...s.log.slice().reverse().map(line=>{const li=document.createElement('li');li.textContent=line;return li}))}
if(location.pathname==='/arena'){
 let model=makeArena(),timer=null;
 function render(){const s=model.inspect();drawArena(s);put('mode',s.label);put('ticks',s.server.tick+' / '+s.client.tick);put('sync',s.matched?'Matched':'Diverged');$('sync').style.color=s.matched?colors.mint:colors.amber;put('delta',s.deltaPatches+' / '+s.deltaBytes+' B');put('snapshot',s.snapshotBytes+' B');put('buffer',s.snapshots);put('replayed',s.replayed+' / '+s.cues);put('notice',s.log.at(-1));$('step').disabled=s.phase===5||Boolean(timer);$('auto').disabled=s.phase===5||Boolean(timer);logs(s);return s}
 $('step').onclick=()=>{model.step();render()};
 $('auto').onclick=()=>{if(timer)return;timer=setInterval(()=>{model.step();if(model.inspect().phase===5){clearInterval(timer);timer=null}render()},600);render()};
 $('reset').onclick=()=>{if(timer)clearInterval(timer);timer=null;model=makeArena();render()};
 window.sample={inspect:()=>model.inspect()};render();
}else{
 let model=makeDungeon(),saved=null;
 function render(){const s=model.inspect();drawDungeon(s);put('mode',s.state);put('round',s.round+' / '+s.ap+' of '+s.maxAp);put('health',s.hp+'/'+s.maxHp+' · '+s.mp+'/'+s.maxMp);put('enemy',s.enemyHp+' / '+s.enemyMax);put('attack',s.attack+' / '+(s.equipped?'Rune':'None'));put('level',s.level+' · '+s.xp+'/'+s.requiredXp);put('items',s.gold+' / '+s.potions);put('hash',s.hash.slice(0,12));put('notice',s.notice||s.log.at(-1));logs(s);const inactive=s.state!=='Exploring'||s.ap===0;for(const id of ['north','south','west','east','attack-btn','skill','potion'])$(id).disabled=inactive;$('equip').disabled=inactive||s.equipped;$('end').disabled=s.state!=='Exploring';return s}
 function act(...args){model.action(...args);render()}
 $('equip').onclick=()=>act('equip');$('attack-btn').onclick=()=>act('attack');$('skill').onclick=()=>act('skill');$('potion').onclick=()=>act('potion');$('end').onclick=()=>act('end');
 const directions={north:[0,-1],south:[0,1],west:[-1,0],east:[1,0]};
 for(const [id,v] of Object.entries(directions))$(id).onclick=()=>act('move',...v);
 window.addEventListener('keydown',e=>{const id=({w:'north',a:'west',s:'south',d:'east',ArrowUp:'north',ArrowDown:'south',ArrowLeft:'west',ArrowRight:'east'})[e.key];if(id&&!e.repeat){e.preventDefault();if(!$(id).disabled)$(id).click()}});
 $('save').onclick=()=>{saved=model.save();$('load').disabled=false;put('notice','Checkpoint saved · '+saved.world.length+' bytes')};
 $('load').onclick=()=>{if(saved){model=makeDungeon(saved);render();put('notice','Checkpoint resumed')}};
 $('reset').onclick=()=>{model=makeDungeon();render()};
 window.sample={inspect:()=>model.inspect()};render();
}
