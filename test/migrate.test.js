import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMigrations, validateMigrations } from '../server/migrate.js';
import * as userProfiles from '../server/migrations/002_user_profiles.js';
import * as inventoryLotsAndPrices from '../server/migrations/003_inventory_lots_and_prices.js';
import * as salespersonRemittances from '../server/migrations/004_salesperson_remittances.js';
import * as stockHandlingTarget from '../server/migrations/005_stock_handling_target.js';
import * as branchStockRuns from '../server/migrations/006_branch_stock_runs.js';
import * as caseInsensitiveBranchNames from '../server/migrations/007_case_insensitive_branch_names.js';

function fakePool(applied = []) {
  const queries = [];
  const client = { query:async(...args)=>{queries.push(args);}, release:()=>{ client.released=true; } };
  return { queries, client, query:async(sql)=>sql.includes('SELECT id')?{rows:applied.map(id=>({id}))}:{rows:[]}, connect:async()=>client };
}

test('runs only migrations that have not been applied', async () => {
  const pool = fakePool(['001_schema']);
  const migrations = [{id:'001_schema',up:async()=>assert.fail('already applied')},{id:'002_inventory',up:async db=>db.query('CREATE INVENTORY')}];
  await applyMigrations(pool,migrations);
  assert.equal(pool.queries.some(([sql])=>sql==='CREATE INVENTORY'),true);
  assert.equal(pool.queries.some(([sql])=>sql==='INSERT INTO yolkbook_schema_migrations(id) VALUES($1)'),true);
  assert.equal(pool.client.released,true);
});

test('rejects duplicate and unordered migration IDs', () => {
  assert.throws(()=>validateMigrations([{id:'002',up:async()=>{}},{id:'001',up:async()=>{}}]),/ordered/);
  assert.throws(()=>validateMigrations([{id:'001',up:async()=>{}},{id:'001',up:async()=>{}}]),/unique/);
});

test('rolls back a failed migration', async () => {
  const pool = fakePool();
  await assert.rejects(()=>applyMigrations(pool,[{id:'001_failure',up:async()=>{throw new Error('bad SQL')}}]),/001_failure failed/);
  assert.equal(pool.queries.some(([sql])=>sql==='ROLLBACK'),true);
});

test('user profile migration adds full name and phone without changing existing rows', async () => {
  const sql = [];
  await userProfiles.up({ query:async statement=>sql.push(statement) });
  assert.equal(userProfiles.id, '002_user_profiles');
  assert.match(sql.join('\n'), /ADD COLUMN IF NOT EXISTS full_name TEXT/);
  assert.match(sql.join('\n'), /ADD COLUMN IF NOT EXISTS phone TEXT/);
});

test('inventory migration adds batch pricing and FIFO allocation tables', async () => {
  const sql=[];
  await inventoryLotsAndPrices.up({query:async statement=>{sql.push(statement);return {rows:[]}}});
  assert.equal(inventoryLotsAndPrices.id,'003_inventory_lots_and_prices');
  assert.match(sql.join('\n'),/yolkbook_inventory_lots/);
  assert.match(sql.join('\n'),/yolkbook_sale_allocations/);
  assert.match(sql.join('\n'),/yolkbook_price_settings/);
});

test('remittance migration adds an indexed cash-handover ledger', async () => {
  const sql=[];
  await salespersonRemittances.up({query:async statement=>sql.push(statement)});
  assert.equal(salespersonRemittances.id,'004_salesperson_remittances');
  assert.match(sql.join('\n'),/yolkbook_remittances/);
  assert.match(sql.join('\n'),/CHECK\(amount > 0\)/);
  assert.match(sql.join('\n'),/yolkbook_remittances_salesperson_time/);
});

test('stock-handling migration adds a configurable per-crate audit target', async () => {
  const sql=[];
  await stockHandlingTarget.up({query:async statement=>sql.push(statement)});
  assert.equal(stockHandlingTarget.id,'005_stock_handling_target');
  assert.match(sql.join('\n'),/stock_handling_per_crate/);
  assert.match(sql.join('\n'),/DEFAULT 10/);
});

test('branch-run migration creates isolated stock cycles and write-off allocations', async () => {
  const sql=[];
  await branchStockRuns.up({query:async statement=>{sql.push(statement);return {rows:[]}}});
  assert.equal(branchStockRuns.id,'006_branch_stock_runs');
  assert.match(sql.join('\n'),/yolkbook_branch_runs/);
  assert.match(sql.join('\n'),/run_id UUID/);
  assert.match(sql.join('\n'),/yolkbook_stock_writeoffs/);
  assert.match(sql.join('\n'),/yolkbook_stock_writeoff_allocations/);
});

test('branch-name migration keeps legacy data and then enforces case-insensitive uniqueness', async () => {
  const sql=[];
  await caseInsensitiveBranchNames.up({query:async statement=>{sql.push(statement);return {rows:[]}}});
  assert.equal(caseInsensitiveBranchNames.id,'007_case_insensitive_branch_names');
  assert.match(sql.join('\n'),/yolkbook_branches_name_case_insensitive/);
  assert.match(sql.join('\n'),/lower\(btrim\(name\)\)/);
});
