import test from 'node:test';
import assert from 'node:assert/strict';
import { canReopenRun, runCloseBlockers, runDto, runLabel } from '../server/runs.js';

test('a stock run cannot close until inventory and custody are both clear',()=>{
  const blockers=runCloseBlockers({remainingEggs:4,outstanding:12.5});
  assert.equal(blockers.length,2);
  assert.equal(blockers[0].type,'stock');
  assert.equal(blockers[1].amount,12.5);
  assert.deepEqual(runCloseBlockers({remainingEggs:0,outstanding:0}),[]);
});

test('a closed run can only reopen while its successor is empty and open',()=>{
  assert.equal(canReopenRun({nextRunStatus:'open',nextRunHasActivity:false}),true);
  assert.equal(canReopenRun({nextRunStatus:'open',nextRunHasActivity:true}),false);
  assert.equal(canReopenRun({nextRunStatus:'closed',nextRunHasActivity:false}),false);
});

test('run dto exposes a branch-safe numeric operational summary',()=>{
  const run=runDto({id:'run-a',branch_id:'branch-a',branch_name:'DND',run_number:'2',name:null,status:'open',opened_at:'2026-07-25T00:00:00.000Z',remaining_eggs:'15',collected:'80',remitted:'70',outstanding:'10',revenue:'80',cost_of_goods:'50',operating_expense:'12',net_profit:'18',record_count:'3'});
  assert.equal(run.name,'Run 2');
  assert.equal(run.remainingEggs,15);
  assert.equal(run.netProfit,18);
  assert.equal(runLabel(3),'Run 3');
});
