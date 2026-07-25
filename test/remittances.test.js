import test from 'node:test';
import assert from 'node:assert/strict';
import { canManageRemittance } from '../server/rules.js';
import { REMITTANCE_METHODS, canHoldRemittanceCustody, remittanceAmount, remittanceBalance, remittanceDate, remittanceDto } from '../server/remittances.js';

const systemAdmin={role:'admin',active:true,must_change_password:false,is_system_admin:true};
const branchAdmin={role:'admin',active:true,must_change_password:false,branch_id:'branch-a'};
const salesperson={role:'salesperson',active:true,must_change_password:false,branch_id:'branch-a'};

test('remittance balance keeps sales collections and owner handovers separate',()=>{
  assert.equal(remittanceBalance(500,300),200);
  assert.equal(remittanceBalance(70,0),70);
});

test('remittance amounts are positive monetary values',()=>{
  assert.equal(remittanceAmount('300'),300);
  assert.equal(remittanceAmount('12.345'),12.35);
  assert.equal(remittanceAmount(0),null);
  assert.equal(remittanceAmount(-1),null);
  assert.equal(remittanceAmount('not money'),null);
});

test('only known payment methods and valid handover dates are accepted',()=>{
  assert.deepEqual(REMITTANCE_METHODS,['Cash','Mobile Money','Bank transfer','Other']);
  assert.ok(remittanceDate('2026-07-22T18:00:00.000Z'));
  assert.equal(remittanceDate('not a date'),null);
});

test('remittance administration is restricted to the admin’s branch',()=>{
  assert.equal(canManageRemittance(systemAdmin,{branch_id:'branch-b'}),true);
  assert.equal(canManageRemittance(branchAdmin,{branch_id:'branch-a'}),true);
  assert.equal(canManageRemittance(branchAdmin,{branch_id:'branch-b'}),false);
  assert.equal(canManageRemittance(salesperson,{branch_id:'branch-a'}),false);
});

test('system managers hold remittance custody only where they have activity',()=>{
  assert.equal(canHoldRemittanceCustody(systemAdmin,'branch-a',false),false);
  assert.equal(canHoldRemittanceCustody({...systemAdmin,branch_id:'branch-a'},'branch-a',false),false);
  assert.equal(canHoldRemittanceCustody(systemAdmin,'branch-a',true),true);
  assert.equal(canHoldRemittanceCustody(branchAdmin,'branch-a',false),true);
  assert.equal(canHoldRemittanceCustody(branchAdmin,'branch-b',true),false);
});

test('the remittance API describes its holder as a team member, regardless of role',()=>{
  const dto=remittanceDto({id:'remittance-a',salesperson_id:'admin-a',custodian_name:'Branch manager',custodian_email:'manager@example.com',branch_id:'branch-a',branch_name:'Main branch',run_id:'run-a',amount:'300.00',method:'Cash',note:null,remitted_at:'2026-07-22T18:00:00.000Z',recorded_by:'owner-a',recorded_by_name:'Owner',recorded_by_email:'owner@example.com',created_at:'2026-07-22T18:00:00.000Z',updated_at:'2026-07-22T18:00:00.000Z'});
  assert.equal(dto.custodianId,'admin-a');
  assert.equal(dto.custodianName,'Branch manager');
  assert.equal(dto.amount,300);
  assert.equal(dto.runId,'run-a');
});
