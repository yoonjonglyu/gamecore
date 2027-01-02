import assert from 'node:assert/strict';
import {makeDungeon} from './dungeon.mjs';
import {makeArena} from './arena.mjs';
import {makeNetSync} from './netsync.mjs';
import {makeRift} from './rift.mjs';
import {makeTagAction} from './tagaction.mjs';
export function verify(){
 const d=makeDungeon();
 assert.equal(d.inspect().attack,15);
 assert.equal(d.action('equip').attack,35);
 assert.deepEqual(d.action('move',1,0).hero,[2,1]);
 const save=d.save(),resumed=makeDungeon(save);
 assert.equal(resumed.inspect().hash,d.inspect().hash);
 const original=d.action('end'),restored=resumed.action('end');
 assert.equal(original.hash,restored.hash);
 assert.deepEqual(restored.enemy,[3,1]);
 assert.equal(resumed.action('move',1,0).ap,2);
 const slash=resumed.action('skill');assert.equal(slash.enemyHp,5);assert.equal(slash.mp,35);
 assert.equal(resumed.action('end').hp,107);
 const victory=resumed.action('attack');
 assert.equal(victory.state,'Vault cleared');assert.equal(victory.gold,10);assert.equal(victory.level,2);
 const a=makeArena(),trace=[];
 trace.push(a.step(),a.step(),a.step(),a.step(),a.step());
 assert(trace[0].matched&&trace[1].matched);
 assert(!trace[2].matched&&!trace[3].matched);assert.equal(trace[2].server.hp,110);
 assert.equal(trace[2].client.hp,120);
 const final=trace[4];assert(final.matched&&final.rollback);
 assert.equal(final.replayed,1);assert.equal(final.cues,1);assert.equal(final.finalTick,4);
 assert(final.deltaPatches>0&&final.snapshotBytes>0);
 const ns=makeNetSync();
 ns.actA(1);ns.actB(-1);ns.step();
 ns.setNetwork({latencyMs:60,jitterMs:30,dropRate:0.3,reorderRate:0.2,duplicateRate:0.1});
 for(let i=0;i<4;i++){ns.actA(1);ns.strikeA(10);ns.actB(-1);ns.step(40);}
 const netFinal=ns.flush();
 assert(netFinal.matched,'Net Sync Lab failed to converge after packet loss');
 assert.equal(netFinal.server.hash,netFinal.clientA.hash);
 assert.equal(netFinal.server.hash,netFinal.clientB.hash);
 // 05 Rift Crypt (Hack & Slash ARPG)
 const db=makeRift();
 const baseAtk=db.inspect().hero.attack,baseDef=db.inspect().hero.defense,baseCrit=db.inspect().hero.critChance,baseHp=db.inspect().hero.maxHp;
 db.barrier();
 db.move(1,0);db.move(1,0);
 db.cleave();db.fireball();
 for(let i=0;i<16&&db.inspect().lootDropped===0;i++){db.cleave();db.fireball();}
 const dbBeforeSave=db.inspect();
 assert(dbBeforeSave.slain>=1&&dbBeforeSave.lootDropped>=1,'Rift Crypt should slay monsters and drop procedural affix loot');
 const dbSave=db.save(),dbResumed=makeRift(dbSave);
 assert.equal(dbResumed.inspect().hash,dbBeforeSave.hash,'Rift Crypt save/resume hash mismatch');
 assert.equal(dbResumed.step().hash,db.step().hash,'Rift Crypt resumed simulation diverged');
 const dbLooted=dbResumed.loot();
 assert(dbLooted.equippedCount>=1,'Rift Crypt loot() should auto-equip at least one rolled upgrade');
 const improved=dbLooted.hero.attack>baseAtk||dbLooted.hero.defense>baseDef||dbLooted.hero.critChance>baseCrit||dbLooted.hero.maxHp>baseHp;
 assert(improved,'Rift Crypt equipped item should improve hero stats');
 // 06 Tag Action Trial (Tag-Action RPG)
 const ta=makeTagAction();
 ta.skill();ta.swap(1);ta.skill();
 assert(ta.inspect().reactions>=1,'Tag Action Trial should trigger elemental reaction via StatusReactionRegistry');
 for(let i=0;i<24&&ta.inspect().boss.fsm!=='windup_strike';i++)ta.step();
 assert.equal(ta.inspect().boss.fsm,'windup_strike','Boss should enter windup_strike');
 const dodged=ta.dodge();
 assert(dodged.perfectDodges>=1&&dodged.timeScale<1,'Perfect Dodge should activate bullet-time');
 for(let i=0;i<36&&ta.inspect().boss.fsm!=='parryable_ring';i++)ta.step();
 assert.equal(ta.inspect().boss.fsm,'parryable_ring','Boss should enter parryable_ring');
 const beforeParryStagger=ta.inspect().boss.stagger;
 const parried=ta.attack();
 assert(parried.parries>=1&&parried.boss.stagger<beforeParryStagger,'Parry should reduce boss stagger');
 ta.pull(10);
 const taBeforeSave=ta.inspect();
 assert.equal(taBeforeSave.gacha.totalPulls,10);
 const taSave=ta.save(),taResumed=makeTagAction(taSave);
 assert.equal(taResumed.inspect().hash,taBeforeSave.hash,'Tag Action save/resume hash mismatch');
 assert.equal(taResumed.step().hash,ta.step().hash,'Tag Action resumed simulation diverged');
 return {
  dungeon:{hash:victory.hash,saveHash:restored.hash,victory},
  arena:final,
  netSync:{tick:netFinal.server.tick,hash:netFinal.server.hash,matched:netFinal.matched,sentPackets:netFinal.net.sentPackets,droppedPackets:netFinal.net.droppedPackets},
  rift:{wave:dbLooted.wave,slain:dbLooted.slain,attack:dbLooted.hero.attack,equippedCount:dbLooted.equippedCount,lootDropped:dbLooted.lootDropped,hash:dbLooted.hash,saveHash:dbBeforeSave.hash},
  tagAction:{bossHp:taBeforeSave.boss.hp,bossStagger:taBeforeSave.boss.stagger,parries:taBeforeSave.parries,perfectDodges:taBeforeSave.perfectDodges,reactions:taBeforeSave.reactions,pityCount:taBeforeSave.gacha.pityCount,totalPulls:taBeforeSave.gacha.totalPulls,hash:taResumed.inspect().hash,saveHash:taBeforeSave.hash}
 };
}
const result=verify();assert.deepEqual(result,verify());console.log(JSON.stringify(result,null,2));