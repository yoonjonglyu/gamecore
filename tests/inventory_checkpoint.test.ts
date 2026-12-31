import { describe, expect, it } from 'vitest';
import { World, InventoryComponent, WorldSerializer } from '../src';

describe('inventory exact checkpoint', () => {
 it('retains split stacks, gaps, and future slot allocation across save/resume', () => {
  const w=new World({seed:'inventory'}), e=w.createEntity(), i=new InventoryComponent();
  e.add(i);
  i.add('sword'); i.add('potion',5,{maxStack:2}); i.add('coin'); i.remove('sword'); i.remove('coin');
  const before=i.items, serializer=new WorldSerializer(), saved=serializer.toJSON(w,{includePrngState:true});
  const next=new World({seed:'inventory'}); serializer.deserialize(saved,next);
  const restored=next.getEntity(e.id)!.get(InventoryComponent)!;
  expect(restored.items).toEqual(before);
  expect(next.hash({includePrngState:true})).toBe(w.hash({includePrngState:true}));
  i.add('gold'); restored.add('gold');
  expect(restored.items).toEqual(i.items);
  expect(next.hash({includePrngState:true})).toBe(w.hash({includePrngState:true}));
 });
 it('accepts legacy ID snapshots and rejects malformed new slot state atomically',()=>{
  const i=new InventoryComponent(); i.add('old');
  expect(()=>i.importState([{slotId:'slot_1',defId:'x',quantity:1},{slotId:'slot_1',defId:'y',quantity:1}],3)).toThrow();
  expect(i.getQuantity('old')).toBe(1);
  const w=new World({seed:'legacy'}),e=w.createEntity();e.add(i);
  const sr=new WorldSerializer(),save=sr.serialize(w);
  const data=save.entities[0].components.find(x=>x.type==='InventoryComponent')!.data;
  delete data.nextSlotId; data.items=[{slotId:'slot_4',defId:'potion',quantity:3}];
  const next=new World({seed:'legacy'});sr.deserialize(save,next);
  const inv=next.getEntity(e.id)!.get(InventoryComponent)!; inv.add('gold');
  expect(inv.items.map(x=>x.slotId)).toEqual(['slot_4','slot_5']);
 });
});
