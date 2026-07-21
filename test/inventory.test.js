import test from 'node:test';
import assert from 'node:assert/strict';
import {allocateFifo,saleEggs} from '../server/inventory.js';

const oldLot={id:'old',remaining_eggs:30,received_eggs:30,acquisition_total:50,crate_price:65,single_egg_price:2.5};
const newLot={id:'new',remaining_eggs:30,received_eggs:30,acquisition_total:60,crate_price:75,single_egg_price:3};

test('FIFO sells the older stock batch before the newer priced batch',()=>{
  const allocations=allocateFifo([oldLot,newLot],{saleType:'single',quantity:31});
  assert.deepEqual(allocations.map(item=>[item.lotId,item.eggs,item.saleAmount]),[['old',30,75],['new',1,3]]);
});
test('crate sale consumes thirty eggs at the lot crate price',()=>{
  assert.deepEqual(allocateFifo([oldLot],{saleType:'crate',quantity:1}).map(item=>item.saleAmount),[65]);
});
test('a sale that exceeds FIFO availability is rejected',()=>assert.throws(()=>allocateFifo([oldLot],{saleType:'single',quantity:31}),/exceeds/));
test('whole sale quantities are enforced',()=>{assert.equal(saleEggs({saleType:'crate',quantity:2}),60);assert.throws(()=>saleEggs({saleType:'single',quantity:1.5}),/valid/)});
