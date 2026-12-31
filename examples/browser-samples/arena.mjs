// Example 02: a stepped server/client authority replay, entirely local.
import {GameWorldManager,DataManager,EntityFactory,GridMap,PositionComponent,StatsComponent,StatModsComponent,SnapshotBuffer,WorldSerializer,WorldDiffer,WorldInspector,CueQueue,createCue} from 'ryuis-gamecore';
const data=new DataManager({items:[{id:'steel_blade',name:'Steel blade',category:'weapon',spec:{weaponType:'sword',attack:15}}],skills:[{id:'dash_slash',name:'Dash slash',mpCost:10,cooldown:100,targetType:'single_enemy',cue:{vfx:'dash_slash_vfx',sfx:'blade.wav'},effects:[{type:'damage',basePower:30}]}],blueprints:[{id:'duelist',tags:['player'],identity:{name:'Duelist'},stats:{hp:120,maxHp:120,mp:50,maxMp:50,attack:20,defense:5},skills:['dash_slash'],inventory:[{itemId:'steel_blade',count:1}]},{id:'dummy_boss',tags:['enemy','boss'],identity:{name:'Training bot'},stats:{hp:200,maxHp:200,attack:15,defense:5}}]});
function bootstrap(){
 const cues=new CueQueue(),mgr=new GameWorldManager({seed:'arena-seed-777',stepMs:16,data,cueQueue:cues});
 mgr.movementSystem.map=GridMap.fromASCII(['......','......'],{'.':{type:'floor',walkable:true}});
 const f=new EntityFactory(mgr.world,data),h=f.spawn('duelist'),b=f.spawn('dummy_boss');h.add(new PositionComponent({x:0,y:0})).add(new StatModsComponent());b.add(new PositionComponent({x:4,y:0}));
 return {mgr,cues,heroId:h.id,bossId:b.id};
}
const labels=['Ready','Equip · agree','Move · agree','Server hit · diverge','Predict skill · diverge','Reconcile · restore'];
export function makeArena(){
 const server=bootstrap(),client=bootstrap(),snapshots=new SnapshotBuffer({capacity:32}),serializer=new WorldSerializer(),differ=new WorldDiffer();
 let phase=0, authoritative=null,delta=null,result=null,cueCount=0;
 let log=['Two independently seeded worlds. Step to send commands.'];
 const add=s=>log=[...log,s].slice(-8);
 const both=(type,payload,tick)=>{for(const side of [server,client])side.mgr.enqueue(type,payload,{tick})};
 const tick=()=>{server.mgr.step(1);client.mgr.step(1);snapshots.capture(client.mgr.runner.tick,client.mgr.world,client.mgr.runner)};
 const skill={type:'skill:use',payload:{casterId:client.heroId,skillId:'dash_slash',targetIds:[client.bossId]},tick:4};
 function step(){
  if(phase===0){both('equipment:equip',{entityId:server.heroId,slot:'weapon',itemId:'steel_blade'},1);tick();differ.captureSnapshot(server.mgr.world);add('T1 · equipment command applied on both worlds.')}
  else if(phase===1){both('movement:move',{entityId:server.heroId,targetX:1,targetY:0},2);tick();delta=differ.createDelta(server.mgr.world);add('T2 · delta contains '+delta.updatedComponents.length+' component patch(es).')}
  else if(phase===2){server.mgr.enqueue('combat:attack',{attackerId:server.bossId,targetId:server.heroId,cue:createCue('hit',{sfx:'slam.wav'},server.bossId,server.heroId).payload},{tick:3});tick();authoritative=serializer.toJSON(server.mgr.world,{includePrngState:true});add('T3 · server attack is not delivered to client.')}
  else if(phase===3){both(skill.type,skill.payload,4);tick();add('T4 · client predicts dash slash; authority still differs.')}
  else if(phase===4){
   // Restore the server snapshot and replay the unacknowledged command.
   result=snapshots.reconcile({serverTick:3,serverState:authoritative,serverHash:authorityHash,world:client.mgr.world,runner:client.mgr.runner,unackedCommands:[skill]});
   cueCount=server.cues.flush().length;add('Reconciled T3 and replayed '+result.replayedCommands+' command(s). '+cueCount+' server cues consumed.');
  }else return inspect();
  if(phase===2)authorityHash=server.mgr.world.hash();
  phase++;return inspect();
 }
 let authorityHash;
 function row(side){
  const h=side.mgr.world.getEntity(side.heroId),b=side.mgr.world.getEntity(side.bossId),s=h.get(StatsComponent),bs=b.get(StatsComponent),p=h.get(PositionComponent);
  return {tick:side.mgr.runner.tick,hp:Math.round(s.hp*100)/100,maxHp:s.maxHp,mp:s.mp,bossHp:Math.round(bs.hp*100)/100,bossMax:bs.maxHp,position:[p.x,p.y],hash:side.mgr.world.hash()};
 }
 function inspect(){
  const a=row(server),b=row(client);
  return {phase,label:labels[phase],server:a,client:b,matched:a.hash===b.hash,deltaPatches:delta?.updatedComponents.length??0,deltaBytes:delta?JSON.stringify(delta).length:0,snapshotBytes:authoritative?.length??0,snapshots:snapshots.size,rollback:result?.rollbackPerformed??false,replayed:result?.replayedCommands??0,finalTick:result?.finalTick??null,cues:cueCount,diff:phase===5?WorldInspector.diffWorlds(server.mgr.world,client.mgr.world):null,log:log.slice()};
 }
 return {step,inspect};
}
