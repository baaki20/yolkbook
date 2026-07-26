import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { applyMigrations } from '../server/migrate.js';
import * as initialSchema from '../server/migrations/001_initial_schema.js';
import * as userProfiles from '../server/migrations/002_user_profiles.js';
import * as inventoryLotsAndPrices from '../server/migrations/003_inventory_lots_and_prices.js';
import * as salespersonRemittances from '../server/migrations/004_salesperson_remittances.js';
import * as stockHandlingTarget from '../server/migrations/005_stock_handling_target.js';
import * as branchStockRuns from '../server/migrations/006_branch_stock_runs.js';
import * as caseInsensitiveBranchNames from '../server/migrations/007_case_insensitive_branch_names.js';

const databaseUrl=process.env.TEST_DATABASE_URL||process.env.DATABASE_URL;
const isLocalDatabase=url=>/@(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(url||'');
const integrationSkip=!databaseUrl
  ? 'Set TEST_DATABASE_URL (or a local DATABASE_URL) to run PostgreSQL integration tests.'
  : !isLocalDatabase(databaseUrl)
    ? 'Integration tests refuse non-local database hosts.'
    : false;
const baselineMigrations=[initialSchema,userProfiles,inventoryLotsAndPrices,salespersonRemittances,stockHandlingTarget];

const quoteIdentifier=value=>`"${value.replaceAll('"','""')}"`;
const amount=value=>Number(value);
const date='2026-07-25';

async function isolatedSchema() {
  const schema=`yolkbook_test_${randomUUID().replaceAll('-','')}`;
  const adminPool=new Pool({connectionString:databaseUrl,ssl:false});
  await adminPool.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
  const pool=new Pool({connectionString:databaseUrl,ssl:false,options:`-c search_path=${schema}`});
  const {rows:[current]}=await pool.query('SELECT current_schema() schema');
  assert.equal(current.schema,schema,'the integration test must be isolated from business data');
  return {
    schema,
    pool,
    async dispose(){
      await pool.end();
      await adminPool.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`);
      await adminPool.end();
    }
  };
}

async function jsonRequest(baseUrl,path,{method='GET',token,body}={}) {
  const response=await fetch(`${baseUrl}${path}`,{
    method,
    headers:{...(token?{authorization:`Bearer ${token}`} : {}),...(body?{'content-type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})
  });
  const text=await response.text();
  return {status:response.status,body:text?JSON.parse(text):null};
}

async function expectedFailure(work) {
  const original=console.error;
  console.error=()=>{};
  try {
    return await work();
  } finally {
    console.error=original;
  }
}

async function startApiInSchema(schema) {
  const original={
    DATABASE_URL:process.env.DATABASE_URL,
    DATABASE_OPTIONS:process.env.DATABASE_OPTIONS,
    YOLKBOOK_DISABLE_AUTOSTART:process.env.YOLKBOOK_DISABLE_AUTOSTART,
    JWT_SECRET:process.env.JWT_SECRET,
    INITIAL_ADMIN_EMAIL:process.env.INITIAL_ADMIN_EMAIL,
    INITIAL_ADMIN_PASSWORD:process.env.INITIAL_ADMIN_PASSWORD
  };
  process.env.DATABASE_URL=databaseUrl;
  process.env.DATABASE_OPTIONS=`-c search_path=${schema}`;
  process.env.YOLKBOOK_DISABLE_AUTOSTART='true';
  process.env.JWT_SECRET='postgres-integration-test-secret';
  process.env.INITIAL_ADMIN_EMAIL='integration-owner@example.test';
  process.env.INITIAL_ADMIN_PASSWORD='integration-password';

  const {app}=await import(`../server.js?postgres-integration=${schema}`);
  const {initialiseDatabase,pool}=await import('../server/database.js');
  await initialiseDatabase();
  const listener=await new Promise((resolve,reject)=>{
    const server=app.listen(0,'127.0.0.1',()=>resolve(server));
    server.once('error',reject);
  });
  const {port}=listener.address();
  return {
    baseUrl:`http://127.0.0.1:${port}`,
    pool,
    async stop(){
      await new Promise((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
      await pool.end();
      for(const [key,value] of Object.entries(original)) {
        if(value===undefined) delete process.env[key];
        else process.env[key]=value;
      }
    }
  };
}

test('PostgreSQL migrations backfill runs and preserve duplicate-branch history before enforcing names', {skip:integrationSkip}, async () => {
  const sandbox=await isolatedSchema();
  try {
    await applyMigrations(sandbox.pool,baselineMigrations);
    const ownerId=randomUUID(),mainId=randomUUID(),duplicateId=randomUUID();
    const movementId=randomUUID(),lotId=randomUUID(),recordId=randomUUID(),duplicateRecordId=randomUUID(),remittanceId=randomUUID();
    await sandbox.pool.query('INSERT INTO yolkbook_branches(id,name,stock_eggs) VALUES($1,$2,30),($3,$4,0)',[mainId,'Main Branch',duplicateId,'main branch']);
    await sandbox.pool.query(`INSERT INTO yolkbook_users(id,email,password_hash,role,must_change_password,is_system_admin)
      VALUES($1,$2,$3,'admin',false,true)`,[ownerId,'owner@example.test','not-used']);
    await sandbox.pool.query('INSERT INTO yolkbook_stock_movements(id,branch_id,crates,cost,created_by) VALUES($1,$2,1,50,$3)',[movementId,mainId,ownerId]);
    await sandbox.pool.query(`INSERT INTO yolkbook_inventory_lots(id,branch_id,stock_movement_id,received_eggs,remaining_eggs,acquisition_total,crate_price,single_egg_price,created_by)
      VALUES($1,$2,$3,30,30,50,65,2.5,$4)`,[lotId,mainId,movementId,ownerId]);
    await sandbox.pool.query('INSERT INTO yolkbook_records(id,record) VALUES($1,$2),($3,$4)',[
      recordId,JSON.stringify({id:recordId,type:'sale',branchId:mainId,sellerId:ownerId,total:65}),
      duplicateRecordId,JSON.stringify({id:duplicateRecordId,type:'expense',branchId:duplicateId,amount:10,category:'Transport'})
    ]);
    await sandbox.pool.query(`INSERT INTO yolkbook_remittances(id,salesperson_id,branch_id,amount,method,remitted_at,recorded_by)
      VALUES($1,$2,$3,65,'Cash',NOW(),$2)`,[remittanceId,ownerId,mainId]);

    await applyMigrations(sandbox.pool,[branchStockRuns]);

    const {rows:runs}=await sandbox.pool.query('SELECT id,branch_id,run_number,status FROM yolkbook_branch_runs ORDER BY branch_id');
    assert.equal(runs.length,2);
    assert.deepEqual(runs.map(run=>[run.run_number,run.status]),[[1,'open'],[1,'open']]);
    const mainRun=runs.find(run=>run.branch_id===mainId);
    assert.ok(mainRun);
    const {rows:[record]}=await sandbox.pool.query('SELECT run_id,record FROM yolkbook_records WHERE id=$1',[recordId]);
    assert.equal(record.run_id,mainRun.id);
    assert.equal(record.record.periodId,mainRun.id);
    for(const [table,id] of [['yolkbook_stock_movements',movementId],['yolkbook_inventory_lots',lotId],['yolkbook_remittances',remittanceId]]) {
      const {rows:[row]}=await sandbox.pool.query(`SELECT run_id FROM ${table} WHERE id=$1`,[id]);
      assert.equal(row.run_id,mainRun.id,`${table} must be assigned to the opening run`);
    }

    const {rows:beforeRename}=await sandbox.pool.query('SELECT id,name FROM yolkbook_branches ORDER BY created_at,id');
    const preserved=beforeRename[0],renamed=beforeRename[1];
    await applyMigrations(sandbox.pool,[caseInsensitiveBranchNames]);
    const {rows:branches}=await sandbox.pool.query('SELECT id,name FROM yolkbook_branches ORDER BY created_at,id');
    assert.equal(branches.find(branch=>branch.id===preserved.id).name,preserved.name);
    assert.match(branches.find(branch=>branch.id===renamed.id).name,new RegExp(`^${renamed.name} \\(legacy [0-9a-f]{8}\\)$`));
    await assert.rejects(
      sandbox.pool.query('INSERT INTO yolkbook_branches(id,name,stock_eggs) VALUES($1,$2,0)',[randomUUID(),' MAIN BRANCH ']),
      error=>error.code==='23505'
    );
  } finally {
    await sandbox.dispose();
  }
});

test('run, write-off, and remittance endpoints enforce the production accounting rules', {skip:integrationSkip}, async () => {
  const sandbox=await isolatedSchema();
  let api;
  try {
    api=await startApiInSchema(sandbox.schema);
    const login=await jsonRequest(api.baseUrl,'/api/auth/login',{method:'POST',body:{email:'integration-owner@example.test',password:'integration-password'}});
    assert.equal(login.status,200);
    const token=login.body.token,ownerId=login.body.user.id;
    const branches=await jsonRequest(api.baseUrl,'/api/branches',{token});
    assert.equal(branches.status,200);
    const main=branches.body.find(branch=>branch.name==='Main branch');
    assert.ok(main);
    const initialRuns=await jsonRequest(api.baseUrl,'/api/runs',{token});
    const opening=initialRuns.body.find(run=>run.branchId===main.id&&run.status==='open');
    assert.ok(opening);

    const stock=await jsonRequest(api.baseUrl,`/api/branches/${main.id}/stock`,{method:'POST',token,body:{crates:1,cost:50,note:'Opening crate',cratePrice:65,singleEggPrice:2.5}});
    assert.equal(stock.status,201);
    const expenseId=randomUUID();
    assert.equal((await jsonRequest(api.baseUrl,'/api/records',{method:'POST',token,body:{id:expenseId,type:'expense',date,category:'Transport',description:'Market trip',amount:10,branchId:main.id}})).status,201);
    const blockedForStock=await expectedFailure(()=>jsonRequest(api.baseUrl,`/api/branches/${main.id}/runs/${opening.id}/close`,{method:'POST',token}));
    assert.equal(blockedForStock.status,409);
    assert.match(blockedForStock.body.error,/egg/i);

    const saleId=randomUUID();
    const sale=await jsonRequest(api.baseUrl,'/api/records',{method:'POST',token,body:{id:saleId,type:'sale',date,saleType:'crate',quantity:1,method:'Cash',branchId:main.id}});
    assert.equal(sale.status,201);
    assert.equal(sale.body.total,65);
    assert.equal(sale.body.costOfGoods,50);
    const blockedForCustody=await expectedFailure(()=>jsonRequest(api.baseUrl,`/api/branches/${main.id}/runs/${opening.id}/close`,{method:'POST',token}));
    assert.equal(blockedForCustody.status,409);
    assert.match(blockedForCustody.body.error,/team members|handover/i);

    const remittance=await jsonRequest(api.baseUrl,'/api/remittances',{method:'POST',token,body:{custodianId:ownerId,branchId:main.id,amount:65,method:'Cash',remittedAt:'2026-07-25T12:00:00.000Z'}});
    assert.equal(remittance.status,201);
    const closed=await jsonRequest(api.baseUrl,`/api/branches/${main.id}/runs/${opening.id}/close`,{method:'POST',token});
    assert.equal(closed.status,200);
    assert.equal(closed.body.closed.status,'closed');
    assert.equal(closed.body.active.status,'open');
    assert.equal(closed.body.active.remainingEggs,0);

    const blockedEdit=await expectedFailure(()=>jsonRequest(api.baseUrl,`/api/records/${expenseId}`,{method:'PATCH',token,body:{description:'Corrected trip',amount:11}}));
    assert.equal(blockedEdit.status,409);
    const blockedRemittanceDelete=await expectedFailure(()=>jsonRequest(api.baseUrl,`/api/remittances/${remittance.body.id}`,{method:'DELETE',token}));
    assert.equal(blockedRemittanceDelete.status,409);

    const reopened=await jsonRequest(api.baseUrl,`/api/branches/${main.id}/runs/${opening.id}/reopen`,{method:'POST',token});
    assert.equal(reopened.status,200);
    assert.equal(reopened.body.status,'open');
    const closedAgain=await jsonRequest(api.baseUrl,`/api/branches/${main.id}/runs/${opening.id}/close`,{method:'POST',token});
    assert.equal(closedAgain.status,200);
    assert.equal((await jsonRequest(api.baseUrl,`/api/branches/${main.id}/stock`,{method:'POST',token,body:{crates:1,cost:50,note:'Successor activity',cratePrice:65,singleEggPrice:2.5}})).status,201);
    const blockedReopen=await expectedFailure(()=>jsonRequest(api.baseUrl,`/api/branches/${main.id}/runs/${opening.id}/reopen`,{method:'POST',token}));
    assert.equal(blockedReopen.status,409);

    const fifoBranch=await jsonRequest(api.baseUrl,'/api/branches',{method:'POST',token,body:{name:'FIFO branch'}});
    assert.equal(fifoBranch.status,201);
    assert.equal((await jsonRequest(api.baseUrl,`/api/branches/${fifoBranch.body.id}/runs`,{method:'POST',token})).status,201);
    assert.equal((await jsonRequest(api.baseUrl,`/api/branches/${fifoBranch.body.id}/stock`,{method:'POST',token,body:{crates:1,cost:60,note:'oldest',cratePrice:65,singleEggPrice:2.5}})).status,201);
    await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal((await jsonRequest(api.baseUrl,`/api/branches/${fifoBranch.body.id}/stock`,{method:'POST',token,body:{crates:1,cost:90,note:'newest',cratePrice:75,singleEggPrice:3}})).status,201);
    const writeoff=await jsonRequest(api.baseUrl,`/api/branches/${fifoBranch.body.id}/write-offs`,{method:'POST',token,body:{eggs:35,reason:'Five eggs cracked in transit'}});
    assert.equal(writeoff.status,201);
    assert.equal(writeoff.body.amount,75);
    const {rows:writeoffAllocations}=await sandbox.pool.query(`
      SELECT lot.note,allocation.eggs,allocation.cost_amount
      FROM yolkbook_stock_writeoff_allocations allocation
      JOIN yolkbook_inventory_lots lot ON lot.id=allocation.lot_id
      ORDER BY lot.received_at,lot.id
    `);
    assert.deepEqual(writeoffAllocations.map(item=>[item.note,item.eggs,amount(item.cost_amount)]),[['oldest',30,60],['newest',5,15]]);

    const concurrentBranch=await jsonRequest(api.baseUrl,'/api/branches',{method:'POST',token,body:{name:'Concurrent handovers'}});
    assert.equal(concurrentBranch.status,201);
    assert.equal((await jsonRequest(api.baseUrl,`/api/branches/${concurrentBranch.body.id}/runs`,{method:'POST',token})).status,201);
    assert.equal((await jsonRequest(api.baseUrl,`/api/branches/${concurrentBranch.body.id}/stock`,{method:'POST',token,body:{crates:1,cost:50,note:'Concurrent test stock',cratePrice:65,singleEggPrice:2.5}})).status,201);
    const salesperson=await jsonRequest(api.baseUrl,'/api/users',{method:'POST',token,body:{email:'handover-member@example.test',fullName:'Handover member',phone:'0240000000',password:'temporary-password',role:'salesperson',branchId:concurrentBranch.body.id}});
    assert.equal(salesperson.status,201);
    const salespersonLogin=await jsonRequest(api.baseUrl,'/api/auth/login',{method:'POST',body:{email:'handover-member@example.test',password:'temporary-password'}});
    assert.equal(salespersonLogin.status,200);
    assert.equal((await jsonRequest(api.baseUrl,'/api/auth/change-password',{method:'POST',token:salespersonLogin.body.token,body:{currentPassword:'temporary-password',newPassword:'member-password'}})).status,200);
    const salespersonToken=(await jsonRequest(api.baseUrl,'/api/auth/login',{method:'POST',body:{email:'handover-member@example.test',password:'member-password'}})).body.token;
    assert.equal((await jsonRequest(api.baseUrl,'/api/records',{method:'POST',token:salespersonToken,body:{id:randomUUID(),type:'sale',date,saleType:'crate',quantity:1,method:'Cash'}})).status,201);
    const memberRemittance=await jsonRequest(api.baseUrl,'/api/remittances',{method:'POST',token,body:{custodianId:salesperson.body.id,branchId:concurrentBranch.body.id,amount:20,method:'Cash',remittedAt:'2026-07-25T12:00:00.000Z'}});
    assert.equal(memberRemittance.status,201);
    const concurrentAttempts=await expectedFailure(()=>Promise.all([1,2].map(()=>jsonRequest(api.baseUrl,'/api/remittances',{method:'POST',token,body:{custodianId:salesperson.body.id,branchId:concurrentBranch.body.id,amount:40,method:'Cash',remittedAt:'2026-07-25T12:00:00.000Z'}}))));
    assert.deepEqual(concurrentAttempts.map(item=>item.status).sort((a,b)=>a-b),[201,400]);
    const {rows:[total]}=await sandbox.pool.query('SELECT COALESCE(SUM(amount),0) amount FROM yolkbook_remittances WHERE branch_id=$1',[concurrentBranch.body.id]);
    assert.equal(amount(total.amount),60);

    const uniqueBranch=await jsonRequest(api.baseUrl,'/api/branches',{method:'POST',token,body:{name:'Warehouse'}});
    assert.equal(uniqueBranch.status,201);
    const duplicateBranch=await jsonRequest(api.baseUrl,'/api/branches',{method:'POST',token,body:{name:' warehouse '}});
    assert.equal(duplicateBranch.status,409);
  } finally {
    if(api) await api.stop();
    await sandbox.dispose();
  }
});
