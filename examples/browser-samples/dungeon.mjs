// Example 01: headless turn systems with a small rules/UI adapter.
import {World, DataManager, EntityFactory, CombatSystem, SkillSystem, InventorySystem,
 StatModSystem, EquipmentSystem, ProgressionSystem, LootSystem, TurnSystem,
 MovementSystem, GridMap, WorldSerializer, StatsComponent, PositionComponent,
 TurnComponent, InventoryComponent, EquipmentComponent, ProgressionComponent,
 LootComponent, StatModsComponent} from 'ryuis-gamecore';
export const tiles=['#########','#.......#','#..#....#','#..#....#','#.......#','#########'];
const map=()=>GridMap.fromASCII(tiles,{'#':{type:'wall',walkable:false},'.':{type:'floor',walkable:true}});
const data=new DataManager({
 items:[{id:'rune_sword',name:'Rune sword',category:'weapon',spec:{weaponType:'sword',attack:20}},{id:'potion_hp',name:'Health potion',category:'consumable',value:30},{id:'gold_coin',name:'Gold coin',category:'material',value:1}],
 skills:[{id:'flame_slash',name:'Flame slash',mpCost:15,cooldown:0,targetType:'single_enemy',effects:[{type:'damage',basePower:35,scaling:{attack:1.2}}]}],
 blueprints:[{id:'hero',tags:['player'],identity:{name:'Guide'},stats:{maxHp:120,maxMp:50,attack:15,defense:5,speed:12},skills:['flame_slash'],inventory:[{itemId:'rune_sword',count:1},{itemId:'potion_hp',count:3}]},{id:'goblin',tags:['enemy'],identity:{name:'Goblin scout'},stats:{maxHp:80,maxMp:0,attack:18,defense:2,speed:8}}]
});
const serializer=new WorldSerializer();
const round=n=>Math.round(n*100)/100;
const pos=e=>e.get(PositionComponent);
const stats=e=>e.get(StatsComponent);
export function makeDungeon(saved){
 const world=new World({seed:'vault-01'}), combat=new CombatSystem({random:world.random}), statMods=new StatModSystem(),
 skills=new SkillSystem(undefined,statMods,undefined,undefined,world.random), inventory=new InventorySystem(),
 equipment=new EquipmentSystem(data,undefined,statMods), progression=new ProgressionSystem(), loot=new LootSystem(progression,world.random), turn=new TurnSystem(), movement=new MovementSystem(map());
 for(const system of [combat,statMods,skills,inventory,equipment,progression,loot,turn,movement])world.addSystem(system);
 let heroId,enemyId;
 if(saved){
  serializer.deserialize(saved.world,world);
  heroId=saved.heroId;enemyId=saved.enemyId;
  turn.importState(saved.turn,world.entities);
 }else{
  const f=new EntityFactory(world,data), hero=f.spawn('hero'),enemy=f.spawn('goblin');
  hero.add(new PositionComponent({x:1,y:1})).add(new TurnComponent({maxActionPoints:2})).add(new ProgressionComponent()).add(new EquipmentComponent()).add(new StatModsComponent());
  enemy.add(new PositionComponent({x:4,y:1})).add(new TurnComponent()).add(new LootComponent({exp:120,items:[{itemId:'gold_coin',chance:1,min:10,max:10}]}));
  heroId=hero.id;enemyId=enemy.id;world.update(16);turn.startRound();
 }
 const hero=()=>world.getEntity(heroId), enemy=()=>world.getEntity(enemyId);
 let log=saved?.log.slice()??['The scout guards the upper corridor. Equip your rune sword.'], notice='';
 const add=(line)=>{log=[...log,line].slice(-8);notice=line};
 world.bus.on('combat:damage',e=>add((e.attackerId===heroId?'Guide':'Scout')+' dealt '+round(e.effective)+' damage'));
 world.bus.on('loot:dropped',e=>add('Loot: '+e.exp+' XP, '+e.items.map(x=>x.quantity+' '+x.itemId).join(', ')));
 world.bus.on('progression:levelup',e=>add('Level up: '+e.oldLevel+' → '+e.newLevel));
 world.bus.on('movement:blocked',e=>add('Movement blocked: '+e.reason));
 const outcome=()=>stats(hero()).isDead?'Defeat':stats(enemy()).isDead?'Vault cleared':'Exploring';
 const canAct=()=>outcome()==='Exploring' && turn.currentEntityId===heroId;
 const ap=()=>hero().get(TurnComponent);
 function enemyTurn(){
  turn.endTurn(heroId);
  if(turn.currentEntityId===enemyId && !stats(enemy()).isDead){
   const a=pos(enemy()),b=pos(hero());
   if(a.manhattanDistanceTo(b)===1)combat.requestAttack({attackerId:enemyId,targetId:heroId});
   else {
    const dirs=[[Math.sign(b.x-a.x),0],[0,Math.sign(b.y-a.y)]].filter(([dx,dy])=>dx||dy);
    const v=dirs.find(([dx,dy])=>tiles[a.y+dy]?.[a.x+dx]==='.' && (a.x+dx!==b.x||a.y+dy!==b.y));
    if(v)movement.requestMove(enemyId,a.x+v[0],a.y+v[1]);
   }
   world.update(16);turn.endTurn(enemyId);
  }
  if(outcome()==='Exploring')turn.startRound();
 }
 function action(type,dx=0,dy=0){
  notice='';
  if(!canAct()){notice=outcome();return inspect()}
  if(type==='end'){enemyTurn();return inspect()}
  if(!ap().canAct){notice='End turn to refresh action points';return inspect()}
  if(type==='move'){
   const a=pos(hero()),old=[a.x,a.y];movement.requestMove(heroId,a.x+dx,a.y+dy);world.update(16);
   if(old[0]===a.x&&old[1]===a.y)return inspect();
   add('Guide moved to '+a.x+', '+a.y);
  }else if(type==='equip'){
   if(hero().get(EquipmentComponent).isEquipped('weapon')){notice='Rune sword already equipped';return inspect()}
   equipment.requestEquip({entityId:heroId,slot:'weapon',itemId:'rune_sword'});world.update(16);add('Rune sword equipped');
  }else if(type==='potion'){
   const inv=hero().get(InventoryComponent),h=stats(hero());
   if(!inv.getQuantity('potion_hp')||h.hp===h.maxHp){notice='Potion needs missing HP and stock';return inspect()}
   inventory.request({type:'remove',entityId:heroId,defId:'potion_hp',quantity:1});world.update(16);
   h.hp=Math.min(h.maxHp,h.hp+30);add('Healed up to 30 HP');
  }else if(type==='attack'||type==='skill'){
   if(pos(hero()).manhattanDistanceTo(pos(enemy()))!==1){notice='Move adjacent to the scout';return inspect()}
   if(type==='skill'){
    if(stats(hero()).mp<15){notice='Not enough MP';return inspect()}
    skills.useSkill({casterId:heroId,skillId:'flame_slash',targetIds:[enemyId]});
   }else combat.requestAttack({attackerId:heroId,targetId:enemyId});
   world.update(16);world.update(16);
  }else return inspect();
  ap().consumeAP(1);
  return inspect();
 }
 function inspect(){
  const h=hero(),e=enemy(),hs=stats(h),es=stats(e),p=h.get(ProgressionComponent),i=h.get(InventoryComponent),equip=h.get(EquipmentComponent);
  return {hero:[pos(h).x,pos(h).y],enemy:[pos(e).x,pos(e).y],hp:round(hs.hp),maxHp:hs.maxHp,mp:round(hs.mp),maxMp:hs.maxMp,enemyHp:round(es.hp),enemyMax:es.maxHp,round:turn.currentRound,ap:ap().actionPoints,maxAp:ap().maxActionPoints,level:p.level,xp:p.currentExp,requiredXp:p.requiredExp,attack:hs.computedAttack(h.get(StatModsComponent)),gold:i.getQuantity('gold_coin'),potions:i.getQuantity('potion_hp'),equipped:equip.isEquipped('weapon'),state:outcome(),hash:world.hash({includePrngState:true}),log:log.slice(),notice};
 }
 return {action,inspect,save:()=>({world:serializer.toJSON(world,{includePrngState:true}),turn:turn.exportState(),heroId,enemyId,log:log.slice()})};
}
