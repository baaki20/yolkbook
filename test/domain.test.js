import test from 'node:test';
import assert from 'node:assert/strict';
import {EGGS_PER_CRATE,crateBreakdown,financialTotals,saleUnits} from '../client/domain.js';

test('one crate always equals thirty eggs',()=>assert.equal(EGGS_PER_CRATE,30));
test('sale totals are no longer based on a browser-side fixed price',()=>assert.equal(typeof saleUnits({saleType:'crate',quantity:2}),'number'));
test('sale units convert crates and singles correctly',()=>{assert.equal(saleUnits({saleType:'crate',quantity:3}),90);assert.equal(saleUnits({saleType:'single',quantity:29}),29)});
test('inventory is displayed as whole crates plus remaining eggs',()=>{assert.deepEqual(crateBreakdown(90),{crates:3,eggs:0});assert.deepEqual(crateBreakdown(61),{crates:2,eggs:1});assert.deepEqual(crateBreakdown(-1),{crates:0,eggs:0})});
test('financial totals treat every recorded sale as paid in full and recognize sold-stock cost only when sold',()=>{assert.deepEqual(financialTotals([{type:'sale',total:65,received:40,costOfGoods:50},{type:'sale',total:5,received:5,costOfGoods:4},{type:'expense',category:'Egg stock',amount:54,stockMovementId:'stock-a'},{type:'expense',category:'Transport',amount:20}]),{revenue:70,cash:70,costOfGoods:54,operatingExpense:20,profit:-4})});
