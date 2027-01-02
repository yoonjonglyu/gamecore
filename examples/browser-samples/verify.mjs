import assert from 'node:assert/strict';
import {makeDungeon} from './dungeon.mjs';
import {makeArena} from './arena.mjs';
import {makeNetSync} from './netsync.mjs';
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
 return {dungeon:{hash:victory.hash,saveHash:restored.hash,victory},arena:final,netSync:{tick:netFinal.server.tick,hash:netFinal.server.hash,matched:netFinal.matched,sentPackets:netFinal.net.sentPackets,droppedPackets:netFinal.net.droppedPackets}};
}
const result=verify();assert.deepEqual(result,verify());console.log(JSON.stringify(result,null,2));