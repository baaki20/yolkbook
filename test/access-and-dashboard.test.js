import test from 'node:test';
import assert from 'node:assert/strict';
import {canAccessBranch,canAddStock,canCreateRecord,canEditRecord,canManageUser,canUseApp,filterDashboardRecords} from '../server/rules.js';

const system={id:'system',role:'admin',active:true,must_change_password:false,is_system_admin:true};
const branchAdmin={id:'admin-a',role:'admin',active:true,must_change_password:false,branch_id:'a'};
const seller={id:'seller-a',role:'salesperson',active:true,must_change_password:false,branch_id:'a'};
const pending={...seller,must_change_password:true};
const saleA={id:'sale-a',type:'sale',sellerId:'seller-a',branchId:'a',date:'2026-07-17'};
const saleB={id:'sale-b',type:'sale',sellerId:'seller-b',branchId:'b',date:'2026-07-18'};
const expenseA={id:'expense-a',type:'expense',branchId:'a',date:'2026-07-19'};

test('a temporary-password account cannot use business functions',()=>{assert.equal(canUseApp(pending),false);assert.equal(canCreateRecord(pending,{type:'sale'}),false)});
test('salespeople can create sales but never expenses',()=>{assert.equal(canCreateRecord(seller,{type:'sale'}),true);assert.equal(canCreateRecord(seller,{type:'expense'}),false)});
test('salespeople can view only their own completed sales',()=>{const otherSeller={...saleA,id:'sale-other',sellerId:'other'};assert.deepEqual(filterDashboardRecords([saleA,otherSeller,expenseA],{sellerId:seller.id}).map(record=>record.id),['sale-a'])});
test('branch scope is enforced while system admin sees every branch',()=>{assert.equal(canAccessBranch(branchAdmin,'a'),true);assert.equal(canAccessBranch(branchAdmin,'b'),false);assert.equal(canAccessBranch(system,'b'),true)});
test('only administrators can add stock, limited to their scope',()=>{assert.equal(canAddStock(branchAdmin,'a'),true);assert.equal(canAddStock(branchAdmin,'b'),false);assert.equal(canAddStock(seller,'a'),false);assert.equal(canAddStock(system,'b'),true)});
test('salespeople edit only their own sales, while admins can edit branch sales',()=>{assert.equal(canEditRecord(seller,saleA),true);assert.equal(canEditRecord(seller,{...saleA,sellerId:'other'}),false);assert.equal(canEditRecord(seller,expenseA),false);assert.equal(canEditRecord(branchAdmin,saleA),true);assert.equal(canEditRecord(branchAdmin,saleB),false);assert.equal(canEditRecord(system,saleB),true)});
test('branch admins manage only team members in their branch',()=>{assert.equal(canManageUser(branchAdmin,{branch_id:'a'}),true);assert.equal(canManageUser(branchAdmin,{branch_id:'b'}),false);assert.equal(canManageUser(system,{branch_id:'b'}),true)});
test('dashboard filters combine branch, salesperson and dates',()=>{const data=[saleA,saleB,expenseA];assert.deepEqual(filterDashboardRecords(data,{branchId:'a'}).map(r=>r.id),['sale-a','expense-a']);assert.deepEqual(filterDashboardRecords(data,{sellerId:'seller-a'}).map(r=>r.id),['sale-a']);assert.deepEqual(filterDashboardRecords(data,{from:'2026-07-18',to:'2026-07-18'}).map(r=>r.id),['sale-b'])});
