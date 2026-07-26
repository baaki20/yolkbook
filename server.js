import express from 'express';
import bcrypt from 'bcryptjs';
import { readFileSync } from 'node:fs';

// Bun inlines these static text imports into the Prisma Compute bundle. Node
// uses the source files directly during local development and tests.
const sourceTextAsset = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const bundledAssets = typeof Bun === 'undefined' ? null : await Promise.all([
  import('./index.html', { with:{ type:'text' } }),
  import('./styles.css', { with:{ type:'text' } }),
  import('./mobile.css', { with:{ type:'text' } }),
  import('./favicon.svg', { with:{ type:'text' } }),
  import('./app.js', { with:{ type:'text' } }),
  import('./client/domain.js', { with:{ type:'text' } })
]);
const [indexHtml,styles,mobileStyles,favicon,clientScript,domainScript] = bundledAssets
  ? bundledAssets.map(asset => asset.default)
  : [
      sourceTextAsset('./index.html'),
      sourceTextAsset('./styles.css'),
      sourceTextAsset('./mobile.css'),
      sourceTextAsset('./favicon.svg'),
      sourceTextAsset('./app.js'),
      sourceTextAsset('./client/domain.js')
    ];
import { initialiseDatabase,pool } from './server/database.js';
import { admin,auth,branchDto,ready,sign,system,userDto } from './server/security.js';
import { allocateFifo,EGGS_PER_CRATE,saleEggs } from './server/inventory.js';
import { canManageRemittance } from './server/rules.js';
import { REMITTANCE_METHODS,canHoldRemittanceCustody,remittanceAmount,remittanceBalance,remittanceDate,remittanceDto } from './server/remittances.js';
import { canReopenRun,runCloseBlockers,runDto,runLabel } from './server/runs.js';

const app = express();
const port = process.env.PORT || 3000;
const units = record => saleEggs(record);
const SALE_PAYMENT_METHODS=['Cash','Mobile Money','Bank transfer'];

app.use(express.json({ limit:'1mb' }));
const branchScope = user => user.is_system_admin ? { sql:'', values:[] } : user.role==='salesperson' ? { sql:" WHERE record->>'sellerId'=$1 AND record->>'type'='sale'", values:[user.id] } : { sql:" WHERE record->>'branchId'=$1", values:[user.branch_id] };
const remittanceScope = user => user.is_system_admin ? { sql:'', values:[] } : user.role==='salesperson' ? { sql:' WHERE r.salesperson_id=$1', values:[user.id] } : { sql:' WHERE r.branch_id=$1', values:[user.branch_id] };
const remittanceSelect = `
  SELECT r.*, custodian.full_name custodian_name, custodian.email custodian_email,
         branch.name branch_name, recorder.full_name recorded_by_name, recorder.email recorded_by_email
  FROM yolkbook_remittances r
  JOIN yolkbook_users custodian ON custodian.id=r.salesperson_id
  JOIN yolkbook_branches branch ON branch.id=r.branch_id
  JOIN yolkbook_users recorder ON recorder.id=r.recorded_by`;

const runSelect = `
  SELECT run.*, branch.name branch_name,
    COALESCE(stock.remaining_eggs,0) remaining_eggs,
    COALESCE(ledger.collected,0) collected,
    COALESCE(handover.remitted,0) remitted,
    COALESCE(ledger.revenue,0) revenue,
    COALESCE(ledger.cost_of_goods,0) cost_of_goods,
    COALESCE(ledger.operating_expense,0) operating_expense,
    COALESCE(ledger.record_count,0) record_count,
    COALESCE(ledger.collected,0)-COALESCE(handover.remitted,0) outstanding,
    COALESCE(ledger.revenue,0)-COALESCE(ledger.cost_of_goods,0)-COALESCE(ledger.operating_expense,0) net_profit
  FROM yolkbook_branch_runs run
  JOIN yolkbook_branches branch ON branch.id=run.branch_id
  LEFT JOIN LATERAL (
    SELECT SUM(remaining_eggs)::int remaining_eggs FROM yolkbook_inventory_lots WHERE run_id=run.id
  ) stock ON true
  LEFT JOIN LATERAL (
    SELECT
      SUM(CASE WHEN record->>'type'='sale' THEN COALESCE(NULLIF(record->>'total','')::numeric,0) ELSE 0 END) collected,
      SUM(CASE WHEN record->>'type'='sale' THEN COALESCE(NULLIF(record->>'total','')::numeric,0) ELSE 0 END) revenue,
      SUM(CASE WHEN record->>'type'='sale' THEN COALESCE(NULLIF(record->>'costOfGoods','')::numeric,0) ELSE 0 END) cost_of_goods,
      SUM(CASE WHEN record->>'type'='expense' AND record->>'category'<>'Egg stock' AND NOT (record ? 'stockMovementId') THEN COALESCE(NULLIF(record->>'amount','')::numeric,0) ELSE 0 END) operating_expense,
      COUNT(*) record_count
    FROM yolkbook_records WHERE run_id=run.id
  ) ledger ON true
  LEFT JOIN LATERAL (
    SELECT SUM(amount) remitted FROM yolkbook_remittances WHERE run_id=run.id
  ) handover ON true`;

async function openRun(branchId,db=pool,{lock=false}={}) {
  const {rows:[run]}=await db.query(`SELECT * FROM yolkbook_branch_runs WHERE branch_id=$1 AND status='open'${lock?' FOR UPDATE':''}`,[branchId]);
  return run;
}

async function requireOpenRun(branchId,db=pool) {
  const run=await openRun(branchId,db,{lock:true});
  if(!run) throw Object.assign(new Error('This branch has no open stock run. Start one before recording stock, sales, expenses, or handovers.'),{status:409});
  return run;
}

async function requireActiveRunForEntry(runId,branchId,db=pool) {
  const {rows:[run]}=await db.query('SELECT * FROM yolkbook_branch_runs WHERE id=$1 AND branch_id=$2 FOR UPDATE',[runId,branchId]);
  if(!run) throw Object.assign(new Error('The stock run for this entry no longer exists.'),{status:404});
  if(run.status!=='open') throw Object.assign(new Error('This stock run is closed. Reopen it before correcting its records.'),{status:409});
  return run;
}

async function runRowsFor(user,db=pool) {
  const scope=user.is_system_admin ? ['',[]] : [' WHERE run.branch_id=$1',[user.branch_id]];
  const {rows}=await db.query(`${runSelect}${scope[0]} ORDER BY branch.name,run.run_number DESC`,scope[1]);
  return rows.map(runDto);
}

async function runSummary(runId,db=pool) {
  const {rows:[run]}=await db.query(`${runSelect} WHERE run.id=$1`,[runId]);
  return runDto(run);
}

function allocateWriteoff(lots,eggs) {
  let remaining=eggs;
  const allocations=[];
  for(const lot of lots) {
    if(!remaining) break;
    const allocated=Math.min(remaining,Number(lot.remaining_eggs));
    if(allocated<=0) continue;
    const unitCost=lot.acquisition_total==null?0:Number(lot.acquisition_total)/Number(lot.received_eggs);
    allocations.push({lotId:lot.id,eggs:allocated,costAmount:Number((allocated*unitCost).toFixed(2))});
    remaining-=allocated;
  }
  if(remaining>0) throw Object.assign(new Error('This write-off exceeds the eggs available in the current stock run.'),{status:400});
  return allocations;
}

async function custodyTotals(salespersonId, branchId, runId, excludedRemittanceId=null, excludedRecordId=null, db=pool) {
  const values=[salespersonId,branchId,runId];
  const remittanceExclusion=excludedRemittanceId ? ` AND id<>$${values.push(excludedRemittanceId)}` : '';
  const recordExclusion=excludedRecordId ? ` AND id<>$${values.push(excludedRecordId)}` : '';
  const { rows:[totals] }=await db.query(`
    SELECT
      COALESCE((SELECT SUM(COALESCE(NULLIF(record->>'total','')::numeric,0))
        FROM yolkbook_records
        WHERE record->>'type'='sale' AND record->>'sellerId'=$1 AND record->>'branchId'=$2 AND run_id=$3::uuid${recordExclusion}),0) collected,
      COALESCE((SELECT SUM(amount) FROM yolkbook_remittances
        WHERE salesperson_id=$1::uuid AND branch_id=$2::uuid AND run_id=$3::uuid${remittanceExclusion}),0) remitted`,values);
  const collected=Number(totals.collected),remitted=Number(totals.remitted);
  return {collected,remitted,outstanding:remittanceBalance(collected,remitted)};
}

async function requireCustodian(custodianId, branchId, runId, db=pool) {
  const database=db||pool;
  const { rows:[custodian] }=await database.query('SELECT u.* FROM yolkbook_users u JOIN yolkbook_branches b ON b.id=$2 WHERE u.id=$1',[custodianId,branchId]);
  if(!custodian) throw Object.assign(new Error('Choose a valid team member and branch.'),{status:400});
  let hasBranchActivity=true;
  if(custodian.is_system_admin) {
    const {rows:[activity]}=await database.query(`
      SELECT EXISTS(
        SELECT 1 FROM yolkbook_records
        WHERE record->>'type'='sale' AND record->>'sellerId'=$1 AND record->>'branchId'=$2 AND run_id=$3::uuid
        UNION ALL
        SELECT 1 FROM yolkbook_remittances WHERE salesperson_id=$1::uuid AND branch_id=$2::uuid AND run_id=$3::uuid
      ) has_branch_activity`,[custodianId,branchId,runId]);
    hasBranchActivity=Boolean(activity?.has_branch_activity);
  }
  if(!canHoldRemittanceCustody(custodian,branchId,hasBranchActivity)) {
    const message=custodian.is_system_admin ? 'This system manager has no sales or handovers in the selected branch.' : 'This team member is not assigned to the selected branch.';
    throw Object.assign(new Error(message),{status:400});
  }
  return custodian;
}

async function assertRemittanceAmount(custodianId, branchId, runId, amount, excludedRemittanceId=null, db=pool) {
  const totals=await custodyTotals(custodianId,branchId,runId,excludedRemittanceId,null,db);
  if(amount>totals.outstanding+0.00001) throw Object.assign(new Error(`This team member has only GH₵${totals.outstanding.toFixed(2)} left to hand over.`),{status:400});
}

async function lockRemittancePairs(client,pairs) {
  const uniquePairs=[...new Map(pairs.map(pair=>[`${pair.custodianId}:${pair.branchId}`,pair])).values()].sort((a,b)=>`${a.custodianId}:${a.branchId}`.localeCompare(`${b.custodianId}:${b.branchId}`));
  for(const pair of uniquePairs) await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[pair.custodianId,pair.branchId]);
}

async function remittanceTransaction(work) {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const result=await work(client);
    await client.query('COMMIT');
    return result;
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function assertSaleKeepsRemittanceCovered(record, excludedRecordId=null, db=pool) {
  if(record?.type!=='sale' || !record.sellerId || !record.branchId) return;
  const collectedAmount=Number(record.total||0);
  if(!Number.isFinite(collectedAmount) || collectedAmount<0) throw Object.assign(new Error('Sale total must be zero or more.'),{status:400});
  const totals=await custodyTotals(record.sellerId,record.branchId,record.periodId,null,excludedRecordId,db);
  const collected=Number((totals.collected+collectedAmount).toFixed(2));
  if(collected+0.00001<totals.remitted) throw Object.assign(new Error('This change would make the team member’s recorded remittances exceed their collected cash. Correct the remittance first.'),{status:400});
}

async function availableEggs(branchId) {
  const { rows:[result] } = await pool.query(`SELECT COALESCE(SUM(l.remaining_eggs),0) available FROM yolkbook_inventory_lots l JOIN yolkbook_branch_runs run ON run.id=l.run_id AND run.status='open' WHERE l.branch_id=$1`, [branchId]);
  return Number(result?.available ?? 0);
}
async function stockFor(user,requestedBranchId) {
  if (!user.is_system_admin) return { availableEggs:await availableEggs(user.branch_id), branchName:user.branch_name, branchId:user.branch_id };
  if(requestedBranchId){const {rows:[branch]}=await pool.query('SELECT * FROM yolkbook_branches WHERE id=$1',[requestedBranchId]);if(!branch)throw Object.assign(new Error('Branch not found.'),{status:404});return {availableEggs:await availableEggs(branch.id),branchName:branch.name,branchId:branch.id};}
  const { rows } = await pool.query(`
    SELECT b.id,b.name,COALESCE(SUM(l.remaining_eggs),0) available
    FROM yolkbook_branches b LEFT JOIN yolkbook_inventory_lots l ON l.branch_id=b.id
      LEFT JOIN yolkbook_branch_runs run ON run.id=l.run_id AND run.status='open'
    WHERE l.id IS NULL OR run.id IS NOT NULL
    GROUP BY b.id,b.name ORDER BY b.name`);
  const branches=rows.map(branch=>({id:branch.id,name:branch.name,availableEggs:Number(branch.available)}));
  return { availableEggs:branches.reduce((sum,branch)=>sum+branch.availableEggs,0), branchName:'All branches', branchId:null, branches };
}

app.post('/api/auth/login', async (req,res,next) => { try {
  const { email,password } = req.body || {};
  const { rows:[user] } = await pool.query(`SELECT u.*, b.name branch_name FROM yolkbook_users u LEFT JOIN yolkbook_branches b ON b.id=u.branch_id WHERE u.email=$1`, [String(email||'').trim().toLowerCase()]);
  if (!user || !user.active || !await bcrypt.compare(password||'',user.password_hash)) return res.status(401).json({ error:'Invalid email or password.' });
  res.json({ token:sign(user), user:userDto(user) });
} catch (error) { next(error); } });
app.get('/api/health', async (_req,res,next) => { try { await pool.query('SELECT 1'); res.json({ ok:true }); } catch (error) { next(error); } });
app.use('/api', auth);
app.get('/api/auth/me', (req,res) => res.json(userDto(req.user)));
app.patch('/api/auth/me', ready, async (req,res,next) => { try {
  if(req.user.role==='salesperson') return res.status(403).json({error:'Salespeople cannot change their display name. Ask an admin to update it.'});
  const fullName=String(req.body?.fullName||'').trim();
  if(!fullName) return res.status(400).json({error:'Enter the name you want the team to see.'});
  const {rows:[user]}=await pool.query('UPDATE yolkbook_users SET full_name=$1 WHERE id=$2 RETURNING *',[fullName,req.user.id]);
  res.json(userDto({...user,branch_name:req.user.branch_name}));
} catch(error){next(error);} });
app.post('/api/auth/change-password', async (req,res,next) => { try {
  const { currentPassword,newPassword } = req.body || {};
  if (!newPassword || newPassword.length < 8) return res.status(400).json({ error:'Use at least 8 characters.' });
  if (!await bcrypt.compare(currentPassword||'', req.user.password_hash)) return res.status(400).json({ error:'Temporary password is incorrect.' });
  await pool.query('UPDATE yolkbook_users SET password_hash=$1,must_change_password=false WHERE id=$2', [await bcrypt.hash(newPassword,12),req.user.id]);
  res.json({ ok:true });
} catch (error) { next(error); } });

app.get('/api/branches', ready, admin, async (req,res,next) => { try {
  const query = req.user.is_system_admin ? ['SELECT * FROM yolkbook_branches ORDER BY name',[]] : ['SELECT * FROM yolkbook_branches WHERE id=$1',[req.user.branch_id]];
  const { rows } = await pool.query(...query); res.json(rows.map(branchDto));
} catch (error) { next(error); } });
app.post('/api/branches', ready, system, async (req,res,next) => { try {
  const { name } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error:'A branch name is required.' });
  const branch = { id:crypto.randomUUID(), name:name.trim(), stockEggs:0 };
  await pool.query('INSERT INTO yolkbook_branches(id,name,stock_eggs) VALUES($1,$2,$3)',[branch.id,branch.name,branch.stockEggs]);
  res.status(201).json(branch);
} catch (error) { error.code==='23505' ? res.status(409).json({ error:'That branch already exists.' }) : next(error); } });
app.patch('/api/branches/:id', ready, system, async (req,res,next) => { try {
  const { name,active } = req.body || {};
  if (name !== undefined && !String(name).trim()) return res.status(400).json({ error:'Branch name cannot be empty.' });
  if (active !== undefined && typeof active !== 'boolean') return res.status(400).json({ error:'Active status must be true or false.' });
  const { rows:[branch] }=await pool.query(`UPDATE yolkbook_branches SET name=COALESCE($1,name),active=COALESCE($2,active) WHERE id=$3 RETURNING *`,[name===undefined?null:String(name).trim(),active===undefined?null:active,req.params.id]);
  if (!branch) return res.status(404).json({ error:'Branch not found.' }); res.json(branchDto(branch));
} catch(error) { error.code==='23505' ? res.status(409).json({ error:'That branch name is already in use.' }) : next(error); } });
app.get('/api/runs', ready, async (req,res,next) => { try {
  res.json(await runRowsFor(req.user));
} catch(error){next(error);} });
app.post('/api/branches/:id/runs', ready, admin, async (req,res,next) => { try {
  if(!canManageRemittance(req.user,{branch_id:req.params.id})) return res.status(403).json({error:'This branch is outside your scope.'});
  const created=await remittanceTransaction(async client=>{
    const {rows:[branch]}=await client.query('SELECT * FROM yolkbook_branches WHERE id=$1 FOR UPDATE',[req.params.id]);
    if(!branch||!branch.active) throw Object.assign(new Error('Branch not found or inactive.'),{status:404});
    if(await openRun(branch.id,client,{lock:true})) throw Object.assign(new Error('This branch already has an open stock run.'),{status:409});
    const {rows:[previous]}=await client.query('SELECT COALESCE(MAX(run_number),0) run_number FROM yolkbook_branch_runs WHERE branch_id=$1',[branch.id]);
    const number=Number(previous.run_number)+1,id=crypto.randomUUID();
    await client.query('INSERT INTO yolkbook_branch_runs(id,branch_id,run_number,name,status,opened_by) VALUES($1,$2,$3,$4,\'open\',$5)',[id,branch.id,number,runLabel(number),req.user.id]);
    return runSummary(id,client);
  });
  res.status(201).json(created);
} catch(error){next(error);} });
app.post('/api/branches/:id/runs/:runId/close', ready, admin, async (req,res,next) => { try {
  if(!canManageRemittance(req.user,{branch_id:req.params.id})) return res.status(403).json({error:'This branch is outside your scope.'});
  const result=await remittanceTransaction(async client=>{
    const {rows:[run]}=await client.query('SELECT * FROM yolkbook_branch_runs WHERE id=$1 AND branch_id=$2 FOR UPDATE',[req.params.runId,req.params.id]);
    if(!run) throw Object.assign(new Error('Stock run not found.'),{status:404});
    if(run.status!=='open') throw Object.assign(new Error('This stock run is already closed.'),{status:409});
    await client.query('SELECT id FROM yolkbook_inventory_lots WHERE run_id=$1 FOR UPDATE',[run.id]);
    const summary=await runSummary(run.id,client),blockers=runCloseBlockers(summary);
    if(blockers.length) throw Object.assign(new Error(blockers.map(blocker=>blocker.message).join(' ')),{status:409,blockers});
    const closeSummary={revenue:summary.revenue,costOfGoods:summary.costOfGoods,operatingExpense:summary.operatingExpense,netProfit:summary.netProfit,remitted:summary.remitted,closedWithEggs:summary.remainingEggs,closedWithCustody:summary.outstanding};
    await client.query('UPDATE yolkbook_branch_runs SET status=\'closed\',closed_at=NOW(),closed_by=$1,close_summary=$2 WHERE id=$3',[req.user.id,closeSummary,run.id]);
    const nextId=crypto.randomUUID(),nextNumber=Number(run.run_number)+1;
    await client.query('INSERT INTO yolkbook_branch_runs(id,branch_id,run_number,name,status,opened_by) VALUES($1,$2,$3,$4,\'open\',$5)',[nextId,run.branch_id,nextNumber,runLabel(nextNumber),req.user.id]);
    return {closed:await runSummary(run.id,client),active:await runSummary(nextId,client)};
  });
  res.json(result);
} catch(error){next(error);} });
app.post('/api/branches/:id/runs/:runId/reopen', ready, admin, async (req,res,next) => { try {
  if(!canManageRemittance(req.user,{branch_id:req.params.id})) return res.status(403).json({error:'This branch is outside your scope.'});
  const reopened=await remittanceTransaction(async client=>{
    const {rows:[run]}=await client.query('SELECT * FROM yolkbook_branch_runs WHERE id=$1 AND branch_id=$2 FOR UPDATE',[req.params.runId,req.params.id]);
    if(!run) throw Object.assign(new Error('Stock run not found.'),{status:404});
    if(run.status!=='closed') throw Object.assign(new Error('Only a closed stock run can be reopened.'),{status:409});
    const {rows:[next]}=await client.query('SELECT * FROM yolkbook_branch_runs WHERE branch_id=$1 AND run_number>$2 ORDER BY run_number LIMIT 1 FOR UPDATE',[run.branch_id,run.run_number]);
    let nextHasActivity=false;
    if(next){const {rows:[activity]}=await client.query(`SELECT EXISTS(SELECT 1 FROM yolkbook_records WHERE run_id=$1 UNION ALL SELECT 1 FROM yolkbook_stock_movements WHERE run_id=$1 UNION ALL SELECT 1 FROM yolkbook_remittances WHERE run_id=$1 UNION ALL SELECT 1 FROM yolkbook_inventory_lots WHERE run_id=$1) has_activity`,[next.id]);nextHasActivity=activity.has_activity;}
    if(!canReopenRun({nextRunStatus:next?.status,nextRunHasActivity:nextHasActivity})) throw Object.assign(new Error('This run cannot be reopened because the following stock run already has activity. Correct the active run instead.'),{status:409});
    if(next) await client.query('DELETE FROM yolkbook_branch_runs WHERE id=$1',[next.id]);
    await client.query('UPDATE yolkbook_branch_runs SET status=\'open\',closed_at=NULL,closed_by=NULL,close_summary=NULL WHERE id=$1',[run.id]);
    return runSummary(run.id,client);
  });
  res.json(reopened);
} catch(error){next(error);} });
app.get('/api/prices', ready, admin, async (_req,res,next) => { try {
  const { rows:[prices] }=await pool.query('SELECT crate_price,single_egg_price,stock_handling_per_crate,updated_at FROM yolkbook_price_settings WHERE id=1');
  res.json({ cratePrice:Number(prices.crate_price), singleEggPrice:Number(prices.single_egg_price), overheadPerCrate:Number(prices.stock_handling_per_crate), updatedAt:prices.updated_at });
} catch(error){next(error);} });
app.put('/api/prices', ready, system, async (req,res,next) => { try {
  const cratePrice=Number(req.body?.cratePrice),singleEggPrice=Number(req.body?.singleEggPrice),hasOverhead=req.body?.overheadPerCrate!==undefined,overheadPerCrate=hasOverhead?Number(req.body.overheadPerCrate):null;
  if(!Number.isFinite(cratePrice)||cratePrice<=0||!Number.isFinite(singleEggPrice)||singleEggPrice<=0) return res.status(400).json({error:'Both selling prices must be greater than zero.'});
  if(hasOverhead&&(!Number.isFinite(overheadPerCrate)||overheadPerCrate<0)) return res.status(400).json({error:'Expected transport and pay per crate cannot be negative.'});
  const {rows:[prices]}=await pool.query('UPDATE yolkbook_price_settings SET crate_price=$1,single_egg_price=$2,stock_handling_per_crate=COALESCE($3,stock_handling_per_crate),updated_at=NOW() WHERE id=1 RETURNING *',[cratePrice,singleEggPrice,overheadPerCrate]);
  res.json({cratePrice:Number(prices.crate_price),singleEggPrice:Number(prices.single_egg_price),overheadPerCrate:Number(prices.stock_handling_per_crate),updatedAt:prices.updated_at});
} catch(error){next(error);} });
app.get('/api/remittances/summary', ready, async (req,res,next) => { try {
  const scope=req.user.is_system_admin ? {sql:'',values:[]} : req.user.role==='salesperson' ? {sql:' WHERE pairs.custodian_id=$1',values:[req.user.id]} : {sql:' WHERE pairs.branch_id=$1',values:[req.user.branch_id]};
  const {rows}=await pool.query(`
    WITH custody_pairs AS (
      SELECT (record->>'sellerId')::uuid custodian_id,(record->>'branchId')::uuid branch_id,r.run_id
      FROM yolkbook_records r JOIN yolkbook_branch_runs run ON run.id=r.run_id AND run.status='open'
      WHERE record->>'type'='sale' AND record ? 'sellerId' AND record ? 'branchId'
      GROUP BY record->>'sellerId',record->>'branchId',r.run_id
      UNION SELECT h.salesperson_id,h.branch_id,h.run_id FROM yolkbook_remittances h JOIN yolkbook_branch_runs run ON run.id=h.run_id AND run.status='open'
      UNION SELECT u.id,u.branch_id,run.id FROM yolkbook_users u JOIN yolkbook_branch_runs run ON run.branch_id=u.branch_id AND run.status='open' WHERE u.branch_id IS NOT NULL AND u.is_system_admin=false
    ), sales AS (
      SELECT record->>'sellerId' custodian_id,record->>'branchId' branch_id,r.run_id,SUM(COALESCE(NULLIF(record->>'total','')::numeric,0)) collected
      FROM yolkbook_records r WHERE record->>'type'='sale' GROUP BY record->>'sellerId',record->>'branchId',r.run_id
    ), remittances AS (
      SELECT salesperson_id,branch_id,run_id,SUM(amount) remitted FROM yolkbook_remittances GROUP BY salesperson_id,branch_id,run_id
    )
    SELECT u.id custodian_id,u.full_name custodian_name,u.email custodian_email,u.active custodian_active,b.id branch_id,b.name branch_name,pairs.run_id,
      COALESCE(sales.collected,0) collected,COALESCE(remittances.remitted,0) remitted
    FROM custody_pairs pairs
    JOIN yolkbook_users u ON u.id=pairs.custodian_id
    JOIN yolkbook_branches b ON b.id=pairs.branch_id
    LEFT JOIN sales ON sales.custodian_id=u.id::text AND sales.branch_id=b.id::text AND sales.run_id=pairs.run_id
    LEFT JOIN remittances ON remittances.salesperson_id=u.id AND remittances.branch_id=b.id AND remittances.run_id=pairs.run_id${scope.sql}
    ORDER BY b.name,u.full_name,u.email`,scope.values);
  const custodians=rows.map(row=>{const collected=Number(row.collected),remitted=Number(row.remitted);return {custodianId:row.custodian_id,custodianName:row.custodian_name||row.custodian_email,custodianEmail:row.custodian_email,custodianActive:row.custodian_active,branchId:row.branch_id,branchName:row.branch_name,runId:row.run_id,collected,remitted,outstanding:remittanceBalance(collected,remitted)}});
  const totals=custodians.reduce((sum,item)=>({collected:sum.collected+item.collected,remitted:sum.remitted+item.remitted,outstanding:sum.outstanding+item.outstanding}),{collected:0,remitted:0,outstanding:0});
  res.json({custodians,totals});
} catch(error){next(error);} });
app.get('/api/remittances', ready, async (req,res,next) => { try {
  const scope=remittanceScope(req.user),{rows}=await pool.query(`${remittanceSelect}${scope.sql} ORDER BY r.remitted_at DESC,r.created_at DESC`,scope.values);
  res.json(rows.map(remittanceDto));
} catch(error){next(error);} });
app.post('/api/remittances', ready, admin, async (req,res,next) => { try {
  const amount=remittanceAmount(req.body?.amount),method=String(req.body?.method||''),remittedAt=remittanceDate(req.body?.remittedAt);
  if(!amount) return res.status(400).json({error:'Enter a remittance amount greater than zero.'});
  if(!REMITTANCE_METHODS.includes(method)) return res.status(400).json({error:'Choose a valid payment method.'});
  if(!remittedAt) return res.status(400).json({error:'Choose a valid remittance date and time.'});
  if(!canManageRemittance(req.user,{branch_id:req.body?.branchId})) return res.status(403).json({error:'This team member is outside your branch.'});
  const saved=await remittanceTransaction(async client=>{
    const run=await requireOpenRun(req.body?.branchId,client);
    const custodian=await requireCustodian(req.body?.custodianId||req.body?.salespersonId,req.body?.branchId,run.id,client);
    await lockRemittancePairs(client,[{custodianId:custodian.id,branchId:req.body.branchId}]);
    await assertRemittanceAmount(custodian.id,req.body.branchId,run.id,amount,null,client);
    const id=crypto.randomUUID(),note=String(req.body?.note||'').trim();
    await client.query('INSERT INTO yolkbook_remittances(id,salesperson_id,branch_id,run_id,amount,method,note,remitted_at,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,custodian.id,req.body.branchId,run.id,amount,method,note||null,remittedAt,req.user.id]);
    const {rows:[created]}=await client.query(`${remittanceSelect} WHERE r.id=$1`,[id]);
    return created;
  });
  res.status(201).json(remittanceDto(saved));
} catch(error){next(error);} });
app.patch('/api/remittances/:id', ready, admin, async (req,res,next) => { try {
  const amount=remittanceAmount(req.body?.amount),method=String(req.body?.method||''),remittedAt=remittanceDate(req.body?.remittedAt);
  if(!amount) return res.status(400).json({error:'Enter a remittance amount greater than zero.'});
  if(!REMITTANCE_METHODS.includes(method)) return res.status(400).json({error:'Choose a valid payment method.'});
  if(!remittedAt) return res.status(400).json({error:'Choose a valid remittance date and time.'});
  const saved=await remittanceTransaction(async client=>{
    const {rows:[existing]}=await client.query('SELECT * FROM yolkbook_remittances WHERE id=$1 FOR UPDATE',[req.params.id]);
    if(!existing) throw Object.assign(new Error('Remittance not found.'),{status:404});
    if(!canManageRemittance(req.user,existing)) throw Object.assign(new Error('This remittance is outside your branch.'),{status:403});
    if(req.body?.branchId!==existing.branch_id) throw Object.assign(new Error('A handover cannot be moved to another branch or stock run. Delete and re-record it in the correct run.'),{status:400});
    await requireActiveRunForEntry(existing.run_id,existing.branch_id,client);
    const custodian=await requireCustodian(req.body?.custodianId||req.body?.salespersonId,existing.branch_id,existing.run_id,client);
    await lockRemittancePairs(client,[{custodianId:existing.salesperson_id,branchId:existing.branch_id},{custodianId:custodian.id,branchId:req.body.branchId}]);
    await assertRemittanceAmount(custodian.id,existing.branch_id,existing.run_id,amount,req.params.id,client);
    const note=String(req.body?.note||'').trim();
    await client.query('UPDATE yolkbook_remittances SET salesperson_id=$1,branch_id=$2,amount=$3,method=$4,note=$5,remitted_at=$6,updated_at=NOW() WHERE id=$7',[custodian.id,req.body.branchId,amount,method,note||null,remittedAt,req.params.id]);
    const {rows:[updated]}=await client.query(`${remittanceSelect} WHERE r.id=$1`,[req.params.id]);
    return updated;
  });
  res.json(remittanceDto(saved));
} catch(error){next(error);} });
app.delete('/api/remittances/:id', ready, admin, async (req,res,next) => { try {
  const {rows:[existing]}=await pool.query('SELECT * FROM yolkbook_remittances WHERE id=$1',[req.params.id]);
  if(!existing) return res.status(204).end();
  if(!canManageRemittance(req.user,existing)) return res.status(403).json({error:'This remittance is outside your branch.'});
  await remittanceTransaction(async client=>{await requireActiveRunForEntry(existing.run_id,existing.branch_id,client);await client.query('DELETE FROM yolkbook_remittances WHERE id=$1',[req.params.id]);});
  res.status(204).end();
} catch(error){next(error);} });
app.post('/api/system/start-fresh', ready, system, async (req,res,next) => { try {
  if(req.body?.confirmation!=='START FRESH') return res.status(400).json({error:'Type START FRESH to confirm this permanent action.'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    // The current system admin remains so the business cannot be locked out.
    await client.query('DELETE FROM yolkbook_stock_writeoff_allocations');
    await client.query('DELETE FROM yolkbook_stock_writeoffs');
    await client.query('DELETE FROM yolkbook_sale_allocations');
    await client.query('DELETE FROM yolkbook_records');
    await client.query('DELETE FROM yolkbook_remittances');
    await client.query('DELETE FROM yolkbook_inventory_lots');
    await client.query('DELETE FROM yolkbook_stock_movements');
    await client.query('DELETE FROM yolkbook_branch_runs');
    await client.query('DELETE FROM yolkbook_users WHERE id<>$1',[req.user.id]);
    await client.query('UPDATE yolkbook_users SET branch_id=NULL,is_system_admin=true,active=true,must_change_password=false WHERE id=$1',[req.user.id]);
    const {rows:[main]}=await client.query('SELECT id FROM yolkbook_branches ORDER BY created_at,id LIMIT 1 FOR UPDATE');
    let mainId=main?.id;
    if(main){await client.query('DELETE FROM yolkbook_branches WHERE id<>$1',[main.id]);await client.query("UPDATE yolkbook_branches SET name='Main branch',stock_eggs=0,active=true WHERE id=$1",[main.id]);}
    else {mainId=crypto.randomUUID();await client.query("INSERT INTO yolkbook_branches(id,name,stock_eggs) VALUES($1,'Main branch',0)",[mainId]);}
    await client.query("INSERT INTO yolkbook_branch_runs(id,branch_id,run_number,name,status,opened_by) VALUES($1,$2,1,'Opening run','open',$3)",[crypto.randomUUID(),mainId,req.user.id]);
    await client.query('UPDATE yolkbook_price_settings SET crate_price=65,single_egg_price=2.5,stock_handling_per_crate=10,updated_at=NOW() WHERE id=1');
    await client.query('COMMIT');res.json({ok:true,message:'Business data cleared. Main branch is ready for a fresh start.'});
  } catch(error){await client.query('ROLLBACK');throw error;} finally{client.release();}
} catch(error){next(error);} });
app.get('/api/branches/:id/lots', ready, admin, async (req,res,next) => { try {
  if(!req.user.is_system_admin&&req.user.branch_id!==req.params.id) return res.status(403).json({error:'This branch is outside your scope.'});
  const {rows}=await pool.query(`SELECT l.id,l.run_id,l.received_eggs,l.remaining_eggs,l.acquisition_total,l.crate_price,l.single_egg_price,l.note,l.received_at,run.name run_name,run.status run_status FROM yolkbook_inventory_lots l JOIN yolkbook_branch_runs run ON run.id=l.run_id WHERE l.branch_id=$1 ORDER BY run.run_number DESC,l.received_at,l.id`,[req.params.id]);
  res.json(rows.map(lot=>({id:lot.id,runId:lot.run_id,runName:lot.run_name,runStatus:lot.run_status,receivedEggs:Number(lot.received_eggs),remainingEggs:Number(lot.remaining_eggs),acquisitionTotal:lot.acquisition_total==null?null:Number(lot.acquisition_total),cratePrice:Number(lot.crate_price),singleEggPrice:Number(lot.single_egg_price),note:lot.note,receivedAt:lot.received_at})));
} catch(error){next(error);} });
app.post('/api/branches/:id/stock', ready, admin, async (req,res,next) => { try {
  const { crates,cost,note,cratePrice,singleEggPrice }=req.body||{}, count=Number(crates), amount=Number(cost);
  if (!Number.isInteger(count) || count<1) return res.status(400).json({ error:'Add stock in whole crates only.' });
  if (!Number.isFinite(amount) || amount<=0) return res.status(400).json({ error:'Enter the total purchase cost for this stock batch.' });
  if (!req.user.is_system_admin && req.params.id!==req.user.branch_id) return res.status(403).json({ error:'You can add stock only to your own branch.' });
  const client=await pool.connect();
  try { await client.query('BEGIN');const run=await requireOpenRun(req.params.id,client); const {rows:[defaults]}=await client.query('SELECT crate_price,single_egg_price FROM yolkbook_price_settings WHERE id=1');const lotCratePrice=cratePrice===''||cratePrice===undefined?Number(defaults.crate_price):Number(cratePrice),lotSingleEggPrice=singleEggPrice===''||singleEggPrice===undefined?Number(defaults.single_egg_price):Number(singleEggPrice);if(!Number.isFinite(lotCratePrice)||lotCratePrice<=0||!Number.isFinite(lotSingleEggPrice)||lotSingleEggPrice<=0)throw Object.assign(new Error('Give this stock batch valid selling prices.'),{status:400});const { rows:[branch] }=await client.query('UPDATE yolkbook_branches SET stock_eggs=stock_eggs+$1 WHERE id=$2 AND active=true RETURNING *',[count*EGGS_PER_CRATE,req.params.id]); if(!branch) throw Object.assign(new Error('Branch not found or inactive.'),{status:404});
    const movementId=crypto.randomUUID(); await client.query('INSERT INTO yolkbook_stock_movements(id,branch_id,run_id,crates,cost,note,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[movementId,branch.id,run.id,count,amount||null,note||null,req.user.id]);
    await client.query('INSERT INTO yolkbook_inventory_lots(id,branch_id,run_id,stock_movement_id,received_eggs,remaining_eggs,acquisition_total,crate_price,single_egg_price,note,created_by) VALUES($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10)',[crypto.randomUUID(),branch.id,run.id,movementId,count*EGGS_PER_CRATE,amount||null,lotCratePrice,lotSingleEggPrice,note||null,req.user.id]);
    if(amount>0){const record={id:crypto.randomUUID(),type:'expense',date:new Date().toISOString().slice(0,10),timestamp:new Date().toISOString(),category:'Egg stock',description:`Stock added: ${count} crate(s)`,cratesReceived:count,amount,method:'',branchId:branch.id,sellerId:req.user.id,note:note||'',stockMovementId:movementId,periodId:run.id};await client.query('INSERT INTO yolkbook_records(id,run_id,record) VALUES($1,$2,$3)',[record.id,run.id,record]);}
    await client.query('COMMIT'); res.status(201).json(branchDto(branch));
  } catch(error){await client.query('ROLLBACK');throw error;} finally {client.release();}
} catch(error){ if(error.status) return res.status(error.status).json({error:error.message}); next(error); } });
app.post('/api/branches/:id/write-offs', ready, admin, async (req,res,next) => { try {
  const eggs=Number(req.body?.eggs),reason=String(req.body?.reason||'').trim();
  if(!Number.isInteger(eggs)||eggs<1) return res.status(400).json({error:'Enter a whole number of eggs to write off.'});
  if(!reason) return res.status(400).json({error:'Record why this stock is being written off.'});
  if(!canManageRemittance(req.user,{branch_id:req.params.id})) return res.status(403).json({error:'This branch is outside your scope.'});
  const saved=await remittanceTransaction(async client=>{
    const run=await requireOpenRun(req.params.id,client);
    const {rows:lots}=await client.query('SELECT * FROM yolkbook_inventory_lots WHERE branch_id=$1 AND run_id=$2 AND remaining_eggs>0 ORDER BY received_at,id FOR UPDATE',[req.params.id,run.id]);
    const allocations=allocateWriteoff(lots,eggs),cost=Number(allocations.reduce((sum,item)=>sum+item.costAmount,0).toFixed(2)),recordId=crypto.randomUUID(),writeoffId=crypto.randomUUID(),timestamp=new Date().toISOString();
    const record={id:recordId,type:'expense',date:timestamp.slice(0,10),timestamp,category:'Stock write-off',description:`Stock write-off: ${eggs} egg${eggs===1?'':'s'} · ${reason}`,amount:cost,method:'',branchId:req.params.id,sellerId:req.user.id,note:reason,writeoffId,periodId:run.id};
    await client.query('INSERT INTO yolkbook_records(id,run_id,record) VALUES($1,$2,$3)',[recordId,run.id,record]);
    await client.query('INSERT INTO yolkbook_stock_writeoffs(id,run_id,branch_id,record_id,eggs,cost_amount,reason,recorded_by,written_off_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[writeoffId,run.id,req.params.id,recordId,eggs,cost,reason,req.user.id,timestamp]);
    for(const allocation of allocations){await client.query('UPDATE yolkbook_inventory_lots SET remaining_eggs=remaining_eggs-$1 WHERE id=$2',[allocation.eggs,allocation.lotId]);await client.query('INSERT INTO yolkbook_stock_writeoff_allocations(id,writeoff_id,lot_id,eggs,cost_amount) VALUES($1,$2,$3,$4,$5)',[crypto.randomUUID(),writeoffId,allocation.lotId,allocation.eggs,allocation.costAmount]);}
    return record;
  });
  res.status(201).json({...saved,actorName:req.user.full_name||req.user.email||'Unknown user'});
} catch(error){next(error);} });

app.get('/api/users', ready, admin, async (req,res,next) => { try {
  const query = req.user.is_system_admin ? ['SELECT u.*,b.name branch_name FROM yolkbook_users u LEFT JOIN yolkbook_branches b ON b.id=u.branch_id ORDER BY u.created_at',[]] : ['SELECT u.*,b.name branch_name FROM yolkbook_users u LEFT JOIN yolkbook_branches b ON b.id=u.branch_id WHERE u.branch_id=$1 ORDER BY u.created_at',[req.user.branch_id]];
  const { rows } = await pool.query(...query); res.json(rows.map(userDto));
} catch (error) { next(error); } });
app.post('/api/users', ready, admin, async (req,res,next) => { try {
  const { email,fullName,phone,password,role,branchId } = req.body || {};
  const assignedBranch = req.user.is_system_admin ? branchId : req.user.branch_id;
  const name=String(fullName||'').trim(), phoneNumber=String(phone||'').trim();
  if (!email || !name || !phoneNumber || !password || password.length<8 || !['admin','salesperson'].includes(role) || !assignedBranch) return res.status(400).json({ error:'Full name, phone, email, role, branch and an 8+ character temporary password are required.' });
  const { rows:[branch] } = await pool.query('SELECT * FROM yolkbook_branches WHERE id=$1',[assignedBranch]);
  if (!branch) return res.status(400).json({ error:'Choose a valid branch.' });
  const user = { id:crypto.randomUUID(), email:String(email).trim().toLowerCase(), fullName:name, phone:phoneNumber, role, branchId:assignedBranch };
  await pool.query('INSERT INTO yolkbook_users(id,email,full_name,phone,password_hash,role,branch_id,must_change_password) VALUES($1,$2,$3,$4,$5,$6,$7,true)',[user.id,user.email,user.fullName,user.phone,await bcrypt.hash(password,12),user.role,user.branchId]);
  res.status(201).json({ ...user, branchName:branch.name, systemAdmin:false, mustChangePassword:true, active:true });
} catch (error) { error.code==='23505' ? res.status(409).json({ error:'Email already exists.' }) : next(error); } });
app.patch('/api/users/:id', ready, admin, async (req,res,next) => { try {
  const { active } = req.body;
  if (typeof active !== 'boolean') return res.status(400).json({ error:'Active status required.' });
  const scope = req.user.is_system_admin ? ['UPDATE yolkbook_users SET active=$1 WHERE id=$2',[active,req.params.id]] : ['UPDATE yolkbook_users SET active=$1 WHERE id=$2 AND branch_id=$3',[active,req.params.id,req.user.branch_id]];
  await pool.query(...scope); res.json({ ok:true });
} catch (error) { next(error); } });
app.post('/api/users/:id/reset-password', ready, admin, async (req,res,next) => { try {
  const { password } = req.body || {};
  if (!password || password.length<8) return res.status(400).json({ error:'Use at least 8 characters.' });
  const scope = req.user.is_system_admin ? ['UPDATE yolkbook_users SET password_hash=$1,must_change_password=true WHERE id=$2',[await bcrypt.hash(password,12),req.params.id]] : ['UPDATE yolkbook_users SET password_hash=$1,must_change_password=true WHERE id=$2 AND branch_id=$3',[await bcrypt.hash(password,12),req.params.id,req.user.branch_id]];
  await pool.query(...scope); res.json({ ok:true });
} catch (error) { next(error); } });

app.get('/api/stock', ready, async (req,res,next) => { try { res.json(await stockFor(req.user,req.query.branchId)); } catch (error) { if(error.status)return res.status(error.status).json({error:error.message});next(error); } });
app.get('/api/sale-preview', ready, async (req,res,next) => { try {
  const branchId=req.user.is_system_admin ? req.query.branchId : req.user.branch_id;
  const quantity=Number(req.query.quantity),saleType=req.query.saleType;
  if(!branchId) return res.status(400).json({error:'Choose a branch before calculating the sale.'});
  if(!Number.isInteger(quantity)||quantity<1||!['single','crate'].includes(saleType)) return res.status(400).json({error:'Choose a valid sale type and quantity.'});
  const run=await openRun(branchId);
  if(!run) return res.status(409).json({error:'This branch has no open stock run. Start one before recording sales.'});
  const {rows:lots}=await pool.query('SELECT * FROM yolkbook_inventory_lots WHERE branch_id=$1 AND run_id=$2 AND remaining_eggs>0 ORDER BY received_at,id',[branchId,run.id]);
  let allocations;try{allocations=allocateFifo(lots,{saleType,quantity});}catch(error){return res.status(400).json({error:error.message});}
  const total=Number(allocations.reduce((sum,item)=>sum+item.saleAmount,0).toFixed(2));
  res.json({total});
} catch(error){next(error);} });
app.get('/api/records', ready, async (req,res,next) => { try { const scope=branchScope(req.user); const { rows }=await pool.query(`SELECT r.record,r.run_id,u.full_name actor_name,u.email actor_email FROM yolkbook_records r LEFT JOIN yolkbook_users u ON u.id::text=r.record->>'sellerId'${scope.sql} ORDER BY r.created_at`,scope.values); res.json(rows.map(row=>({...row.record,periodId:row.run_id||row.record.periodId,actorName:row.actor_name||row.actor_email||'Unknown user'}))); } catch(error){next(error);} });
app.post('/api/records', ready, async (req,res,next) => { try {
  const record={...req.body};
  if (!record?.id || !record?.type || !record?.date) return res.status(400).json({ error:'Complete record required.' });
  if (!req.user.is_system_admin && !req.user.branch_id) return res.status(403).json({ error:'Your account is not assigned to a branch.' });
  if (req.user.role==='salesperson' && record.type!=='sale') return res.status(403).json({ error:'Salespeople can record sales only.' });
  if (record.type==='sale' && !SALE_PAYMENT_METHODS.includes(record.method)) return res.status(400).json({ error:'Choose Cash, Mobile Money, or Bank transfer for a fully paid sale.' });
  record.branchId=req.user.is_system_admin ? (record.branchId || null) : req.user.branch_id;
  if (!record.branchId) return res.status(400).json({ error:'Choose a branch before recording a sale.' });
  record.sellerId=req.user.id; record.timestamp=record.timestamp || new Date().toISOString();
  if(record.type!=='sale'){
    const client=await pool.connect();
    try {await client.query('BEGIN');const run=await requireOpenRun(record.branchId,client);record.periodId=run.id;await client.query('INSERT INTO yolkbook_records(id,run_id,record) VALUES($1,$2,$3) ON CONFLICT (id) DO NOTHING',[record.id,run.id,record]);await client.query('COMMIT');return res.status(201).json({...record,actorName:req.user.full_name||req.user.email||'Unknown user'});} catch(error){await client.query('ROLLBACK');throw error;} finally{client.release();}
  }
  const client=await pool.connect();
  try {await client.query('BEGIN');const run=await requireOpenRun(record.branchId,client);record.periodId=run.id;const {rows:lots}=await client.query('SELECT * FROM yolkbook_inventory_lots WHERE branch_id=$1 AND run_id=$2 AND remaining_eggs>0 ORDER BY received_at,id FOR UPDATE',[record.branchId,run.id]);let allocations;try{allocations=allocateFifo(lots,record);}catch(error){throw Object.assign(error,{status:400});}record.total=Number(allocations.reduce((sum,item)=>sum+item.saleAmount,0).toFixed(2));record.received=record.total;record.costOfGoods=Number(allocations.reduce((sum,item)=>sum+(item.costAmount||0),0).toFixed(2));record.priceSource='fifo-lots';await client.query('INSERT INTO yolkbook_records(id,run_id,record) VALUES($1,$2,$3)',[record.id,run.id,record]);for(const item of allocations){await client.query('UPDATE yolkbook_inventory_lots SET remaining_eggs=remaining_eggs-$1 WHERE id=$2',[item.eggs,item.lotId]);await client.query('INSERT INTO yolkbook_sale_allocations(id,sale_record_id,lot_id,eggs,sale_amount,cost_amount) VALUES($1,$2,$3,$4,$5,$6)',[crypto.randomUUID(),record.id,item.lotId,item.eggs,item.saleAmount,item.costAmount]);}await client.query('COMMIT');res.status(201).json({...record,actorName:req.user.full_name||req.user.email||'Unknown user'});
  } catch(error){await client.query('ROLLBACK');throw error;} finally{client.release();}
} catch(error){next(error);} });
app.patch('/api/records/:id', ready, async (req,res,next) => { try {
  const record=req.body,{ rows:[old] }=await pool.query('SELECT record,run_id FROM yolkbook_records WHERE id=$1',[req.params.id]);
  if (!old) return res.status(404).json({ error:'Sale not found.' });
  if (!req.user.is_system_admin && old.record.branchId!==req.user.branch_id) return res.status(403).json({ error:'This record is outside your branch.' });
  if (req.user.role==='salesperson') return res.status(403).json({ error:'Salespeople can record sales and view their history, but cannot change completed records.' });
  if(old.record.writeoffId) return res.status(400).json({error:'A stock write-off is an inventory adjustment and cannot be edited here.'});
  if(old.record.priceSource==='fifo-lots') return res.status(400).json({error:'Lot-priced sales cannot be edited. Delete and record the corrected sale so stock prices remain accurate.'});
  const client=await pool.connect();try{await client.query('BEGIN');await requireActiveRunForEntry(old.run_id,old.record.branchId,client);record.type=old.record.type; record.branchId=old.record.branchId; record.sellerId=old.record.sellerId; record.periodId=old.run_id;record.timestamp=old.record.timestamp || new Date().toISOString(); if(record.type==='sale'){if(!SALE_PAYMENT_METHODS.includes(record.method)) return res.status(400).json({error:'Choose Cash, Mobile Money, or Bank transfer for a fully paid sale.'});record.total=Number(record.total||old.record.total||0);record.received=record.total;}
  if (record.type==='sale' && units(record)>await availableEggs(record.branchId)+units(old.record)) return res.status(400).json({ error:'This sale exceeds the eggs available in this branch.' });
  await assertSaleKeepsRemittanceCovered(record,req.params.id,client);
  await client.query('UPDATE yolkbook_records SET record=$1 WHERE id=$2',[record,req.params.id]);await client.query('COMMIT');res.json(record);}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
} catch(error){next(error);} });
app.delete('/api/records/:id', ready, async (req,res,next) => { try {
  const { rows:[old] }=await pool.query('SELECT record,run_id FROM yolkbook_records WHERE id=$1',[req.params.id]); if(!old) return res.status(204).end();
  if (old.record.stockMovementId) return res.status(400).json({ error:'This expense belongs to an inventory addition and cannot be deleted here.' });
  if (old.record.writeoffId) return res.status(400).json({ error:'This expense belongs to a stock write-off and cannot be deleted here.' });
  if (!req.user.is_system_admin && old.record.branchId!==req.user.branch_id) return res.status(403).json({ error:'This record is outside your branch.' });
  if (req.user.role==='salesperson') return res.status(403).json({ error:'Salespeople can record sales and view their history, but cannot delete completed records.' });
  const client=await pool.connect();try{await client.query('BEGIN');await requireActiveRunForEntry(old.run_id,old.record.branchId,client);await assertSaleKeepsRemittanceCovered({...old.record,total:0,periodId:old.run_id},req.params.id,client);if(old.record.priceSource==='fifo-lots'){const {rows:allocations}=await client.query('SELECT lot_id,eggs FROM yolkbook_sale_allocations WHERE sale_record_id=$1 FOR UPDATE',[req.params.id]);for(const allocation of allocations)await client.query('UPDATE yolkbook_inventory_lots SET remaining_eggs=remaining_eggs+$1 WHERE id=$2',[allocation.eggs,allocation.lot_id]);}await client.query('DELETE FROM yolkbook_records WHERE id=$1',[req.params.id]);await client.query('COMMIT');res.status(204).end();}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
} catch(error){next(error);} });

const noCache=(res,type,body)=>res.set('Cache-Control','no-store, max-age=0').type(type).send(body);
app.get('/styles.css',(_req,res)=>noCache(res,'text/css',styles));
app.get('/mobile.css',(_req,res)=>noCache(res,'text/css',mobileStyles));
app.get('/favicon.svg',(_req,res)=>noCache(res,'image/svg+xml',favicon));
app.get('/app.js',(_req,res)=>noCache(res,'application/javascript',clientScript));
app.get('/client/domain.js',(_req,res)=>noCache(res,'application/javascript',domainScript));
app.get('*',(_req,res)=>noCache(res,'html',indexHtml));
app.use((error,_req,res,_next)=>{ console.error(error); res.status(error.status||500).json({ error:error.message||'Server error.' }); });

async function start(){await initialiseDatabase();app.listen(port);}
if(process.env.YOLKBOOK_DISABLE_AUTOSTART!=='true') {
  start().catch(error=>{console.error(error);process.exit(1)});
}

export { app };
