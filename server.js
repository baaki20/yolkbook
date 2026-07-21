import express from 'express';
import bcrypt from 'bcryptjs';
import indexHtml from './index.html' with { type: 'text' };
import styles from './styles.css' with { type: 'text' };
import mobileStyles from './mobile.css' with { type: 'text' };
import clientScript from './app.js' with { type: 'text' };
import domainScript from './client/domain.js' with { type: 'text' };
import { initialiseDatabase,pool } from './server/database.js';
import { admin,auth,branchDto,ready,sign,system,userDto } from './server/security.js';
import { allocateFifo,EGGS_PER_CRATE,saleEggs } from './server/inventory.js';

const app = express();
const port = process.env.PORT || 3000;
const units = record => saleEggs(record);

app.use(express.json({ limit:'1mb' }));
const branchScope = user => user.is_system_admin ? { sql:'', values:[] } : user.role==='salesperson' ? { sql:" WHERE record->>'sellerId'=$1 AND record->>'type'='sale'", values:[user.id] } : { sql:" WHERE record->>'branchId'=$1", values:[user.branch_id] };

async function availableEggs(branchId) {
  const { rows:[result] } = await pool.query('SELECT COALESCE(SUM(remaining_eggs),0) available FROM yolkbook_inventory_lots WHERE branch_id=$1', [branchId]);
  return Number(result?.available ?? 0);
}
async function stockFor(user,requestedBranchId) {
  if (!user.is_system_admin) return { availableEggs:await availableEggs(user.branch_id), branchName:user.branch_name, branchId:user.branch_id };
  if(requestedBranchId){const {rows:[branch]}=await pool.query('SELECT * FROM yolkbook_branches WHERE id=$1',[requestedBranchId]);if(!branch)throw Object.assign(new Error('Branch not found.'),{status:404});return {availableEggs:await availableEggs(branch.id),branchName:branch.name,branchId:branch.id};}
  const { rows } = await pool.query(`
    SELECT b.id,b.name,COALESCE(SUM(l.remaining_eggs),0) available
    FROM yolkbook_branches b LEFT JOIN yolkbook_inventory_lots l ON l.branch_id=b.id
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
app.get('/api/prices', ready, admin, async (_req,res,next) => { try {
  const { rows:[prices] }=await pool.query('SELECT crate_price,single_egg_price,updated_at FROM yolkbook_price_settings WHERE id=1');
  res.json({ cratePrice:Number(prices.crate_price), singleEggPrice:Number(prices.single_egg_price), updatedAt:prices.updated_at });
} catch(error){next(error);} });
app.put('/api/prices', ready, system, async (req,res,next) => { try {
  const cratePrice=Number(req.body?.cratePrice),singleEggPrice=Number(req.body?.singleEggPrice);
  if(!Number.isFinite(cratePrice)||cratePrice<=0||!Number.isFinite(singleEggPrice)||singleEggPrice<=0) return res.status(400).json({error:'Both selling prices must be greater than zero.'});
  const {rows:[prices]}=await pool.query('UPDATE yolkbook_price_settings SET crate_price=$1,single_egg_price=$2,updated_at=NOW() WHERE id=1 RETURNING *',[cratePrice,singleEggPrice]);
  res.json({cratePrice:Number(prices.crate_price),singleEggPrice:Number(prices.single_egg_price),updatedAt:prices.updated_at});
} catch(error){next(error);} });
app.post('/api/system/start-fresh', ready, system, async (req,res,next) => { try {
  if(req.body?.confirmation!=='START FRESH') return res.status(400).json({error:'Type START FRESH to confirm this permanent action.'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    // The current system admin remains so the business cannot be locked out.
    await client.query('DELETE FROM yolkbook_sale_allocations');
    await client.query('DELETE FROM yolkbook_records');
    await client.query('DELETE FROM yolkbook_inventory_lots');
    await client.query('DELETE FROM yolkbook_stock_movements');
    await client.query('DELETE FROM yolkbook_users WHERE id<>$1',[req.user.id]);
    await client.query('UPDATE yolkbook_users SET branch_id=NULL,is_system_admin=true,active=true,must_change_password=false WHERE id=$1',[req.user.id]);
    const {rows:[main]}=await client.query('SELECT id FROM yolkbook_branches ORDER BY created_at,id LIMIT 1 FOR UPDATE');
    if(main){await client.query('DELETE FROM yolkbook_branches WHERE id<>$1',[main.id]);await client.query("UPDATE yolkbook_branches SET name='Main branch',stock_eggs=0,active=true WHERE id=$1",[main.id]);}
    else await client.query("INSERT INTO yolkbook_branches(id,name,stock_eggs) VALUES($1,'Main branch',0)",[crypto.randomUUID()]);
    await client.query('UPDATE yolkbook_price_settings SET crate_price=65,single_egg_price=2.5,updated_at=NOW() WHERE id=1');
    await client.query('COMMIT');res.json({ok:true,message:'Business data cleared. Main branch is ready for a fresh start.'});
  } catch(error){await client.query('ROLLBACK');throw error;} finally{client.release();}
} catch(error){next(error);} });
app.get('/api/branches/:id/lots', ready, admin, async (req,res,next) => { try {
  if(!req.user.is_system_admin&&req.user.branch_id!==req.params.id) return res.status(403).json({error:'This branch is outside your scope.'});
  const {rows}=await pool.query(`SELECT id,received_eggs,remaining_eggs,acquisition_total,crate_price,single_egg_price,note,received_at FROM yolkbook_inventory_lots WHERE branch_id=$1 ORDER BY received_at,id`,[req.params.id]);
  res.json(rows.map(lot=>({id:lot.id,receivedEggs:Number(lot.received_eggs),remainingEggs:Number(lot.remaining_eggs),acquisitionTotal:lot.acquisition_total==null?null:Number(lot.acquisition_total),cratePrice:Number(lot.crate_price),singleEggPrice:Number(lot.single_egg_price),note:lot.note,receivedAt:lot.received_at})));
} catch(error){next(error);} });
app.post('/api/branches/:id/stock', ready, admin, async (req,res,next) => { try {
  const { crates,cost,note,cratePrice,singleEggPrice }=req.body||{}, count=Number(crates), amount=Number(cost||0);
  if (!Number.isInteger(count) || count<1) return res.status(400).json({ error:'Add stock in whole crates only.' });
  if (!Number.isFinite(amount) || amount<0) return res.status(400).json({ error:'Cost must be zero or more.' });
  if (!req.user.is_system_admin && req.params.id!==req.user.branch_id) return res.status(403).json({ error:'You can add stock only to your own branch.' });
  const client=await pool.connect();
  try { await client.query('BEGIN'); const {rows:[defaults]}=await client.query('SELECT crate_price,single_egg_price FROM yolkbook_price_settings WHERE id=1');const lotCratePrice=cratePrice===''||cratePrice===undefined?Number(defaults.crate_price):Number(cratePrice),lotSingleEggPrice=singleEggPrice===''||singleEggPrice===undefined?Number(defaults.single_egg_price):Number(singleEggPrice);if(!Number.isFinite(lotCratePrice)||lotCratePrice<=0||!Number.isFinite(lotSingleEggPrice)||lotSingleEggPrice<=0)throw Object.assign(new Error('Give this stock batch valid selling prices.'),{status:400});const { rows:[branch] }=await client.query('UPDATE yolkbook_branches SET stock_eggs=stock_eggs+$1 WHERE id=$2 AND active=true RETURNING *',[count*EGGS_PER_CRATE,req.params.id]); if(!branch) throw Object.assign(new Error('Branch not found or inactive.'),{status:404});
    const movementId=crypto.randomUUID(); await client.query('INSERT INTO yolkbook_stock_movements(id,branch_id,crates,cost,note,created_by) VALUES($1,$2,$3,$4,$5,$6)',[movementId,branch.id,count,amount||null,note||null,req.user.id]);
    await client.query('INSERT INTO yolkbook_inventory_lots(id,branch_id,stock_movement_id,received_eggs,remaining_eggs,acquisition_total,crate_price,single_egg_price,note,created_by) VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8,$9)',[crypto.randomUUID(),branch.id,movementId,count*EGGS_PER_CRATE,amount||null,lotCratePrice,lotSingleEggPrice,note||null,req.user.id]);
    if(amount>0){const record={id:crypto.randomUUID(),type:'expense',date:new Date().toISOString().slice(0,10),timestamp:new Date().toISOString(),category:'Egg stock',description:`Stock added: ${count} crate(s)`,amount,method:'',branchId:branch.id,sellerId:req.user.id,note:note||'',stockMovementId:movementId};await client.query('INSERT INTO yolkbook_records(id,record) VALUES($1,$2)',[record.id,record]);}
    await client.query('COMMIT'); res.status(201).json(branchDto(branch));
  } catch(error){await client.query('ROLLBACK');throw error;} finally {client.release();}
} catch(error){ if(error.status) return res.status(error.status).json({error:error.message}); next(error); } });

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
app.get('/api/records', ready, async (req,res,next) => { try { const scope=branchScope(req.user); const { rows }=await pool.query(`SELECT record FROM yolkbook_records${scope.sql} ORDER BY created_at`,scope.values); res.json(rows.map(row=>row.record)); } catch(error){next(error);} });
app.post('/api/records', ready, async (req,res,next) => { try {
  const record={...req.body};
  if (!record?.id || !record?.type || !record?.date) return res.status(400).json({ error:'Complete record required.' });
  if (!req.user.is_system_admin && !req.user.branch_id) return res.status(403).json({ error:'Your account is not assigned to a branch.' });
  if (req.user.role==='salesperson' && record.type!=='sale') return res.status(403).json({ error:'Salespeople can record sales only.' });
  record.branchId=req.user.is_system_admin ? (record.branchId || null) : req.user.branch_id;
  if (!record.branchId) return res.status(400).json({ error:'Choose a branch before recording a sale.' });
  record.sellerId=req.user.id; record.timestamp=record.timestamp || new Date().toISOString();
  if(record.type!=='sale'){await pool.query('INSERT INTO yolkbook_records(id,record) VALUES($1,$2) ON CONFLICT (id) DO NOTHING',[record.id,record]);return res.status(201).json(record);}
  const client=await pool.connect();
  try {await client.query('BEGIN');const {rows:lots}=await client.query('SELECT * FROM yolkbook_inventory_lots WHERE branch_id=$1 AND remaining_eggs>0 ORDER BY received_at,id FOR UPDATE',[record.branchId]);let allocations;try{allocations=allocateFifo(lots,record);}catch(error){throw Object.assign(error,{status:400});}record.total=Number(allocations.reduce((sum,item)=>sum+item.saleAmount,0).toFixed(2));record.received=Math.min(Math.max(0,Number(record.received||0)),record.total);record.costOfGoods=Number(allocations.reduce((sum,item)=>sum+(item.costAmount||0),0).toFixed(2));record.priceSource='fifo-lots';await client.query('INSERT INTO yolkbook_records(id,record) VALUES($1,$2)',[record.id,record]);for(const item of allocations){await client.query('UPDATE yolkbook_inventory_lots SET remaining_eggs=remaining_eggs-$1 WHERE id=$2',[item.eggs,item.lotId]);await client.query('INSERT INTO yolkbook_sale_allocations(id,sale_record_id,lot_id,eggs,sale_amount,cost_amount) VALUES($1,$2,$3,$4,$5,$6)',[crypto.randomUUID(),record.id,item.lotId,item.eggs,item.saleAmount,item.costAmount]);}await client.query('COMMIT');res.status(201).json(record);
  } catch(error){await client.query('ROLLBACK');throw error;} finally{client.release();}
} catch(error){next(error);} });
app.patch('/api/records/:id', ready, async (req,res,next) => { try {
  const record=req.body,{ rows:[old] }=await pool.query('SELECT record FROM yolkbook_records WHERE id=$1',[req.params.id]);
  if (!old) return res.status(404).json({ error:'Sale not found.' });
  if (!req.user.is_system_admin && old.record.branchId!==req.user.branch_id) return res.status(403).json({ error:'This record is outside your branch.' });
  if (req.user.role==='salesperson') return res.status(403).json({ error:'Salespeople can record sales and view their history, but cannot change completed records.' });
  if(old.record.priceSource==='fifo-lots') return res.status(400).json({error:'Lot-priced sales cannot be edited. Delete and record the corrected sale so stock prices remain accurate.'});
  record.branchId=old.record.branchId; record.sellerId=old.record.sellerId; record.timestamp=old.record.timestamp || new Date().toISOString();
  if (record.type==='sale' && units(record)>await availableEggs(record.branchId)+units(old.record)) return res.status(400).json({ error:'This sale exceeds the eggs available in this branch.' });
  await pool.query('UPDATE yolkbook_records SET record=$1 WHERE id=$2',[record,req.params.id]); res.json(record);
} catch(error){next(error);} });
app.delete('/api/records/:id', ready, async (req,res,next) => { try {
  const { rows:[old] }=await pool.query('SELECT record FROM yolkbook_records WHERE id=$1',[req.params.id]); if(!old) return res.status(204).end();
  if (old.record.stockMovementId) return res.status(400).json({ error:'This expense belongs to an inventory addition and cannot be deleted here.' });
  if (!req.user.is_system_admin && old.record.branchId!==req.user.branch_id) return res.status(403).json({ error:'This record is outside your branch.' });
  if (req.user.role==='salesperson') return res.status(403).json({ error:'Salespeople can record sales and view their history, but cannot delete completed records.' });
  const client=await pool.connect();try{await client.query('BEGIN');if(old.record.priceSource==='fifo-lots'){const {rows:allocations}=await client.query('SELECT lot_id,eggs FROM yolkbook_sale_allocations WHERE sale_record_id=$1 FOR UPDATE',[req.params.id]);for(const allocation of allocations)await client.query('UPDATE yolkbook_inventory_lots SET remaining_eggs=remaining_eggs+$1 WHERE id=$2',[allocation.eggs,allocation.lot_id]);}await client.query('DELETE FROM yolkbook_records WHERE id=$1',[req.params.id]);await client.query('COMMIT');res.status(204).end();}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
} catch(error){next(error);} });

const noCache=(res,type,body)=>res.set('Cache-Control','no-store, max-age=0').type(type).send(body);
app.get('/styles.css',(_req,res)=>noCache(res,'text/css',styles));
app.get('/mobile.css',(_req,res)=>noCache(res,'text/css',mobileStyles));
app.get('/app.js',(_req,res)=>noCache(res,'application/javascript',clientScript));
app.get('/client/domain.js',(_req,res)=>noCache(res,'application/javascript',domainScript));
app.get('*',(_req,res)=>noCache(res,'html',indexHtml));
app.use((error,_req,res,_next)=>{ console.error(error); res.status(error.status||500).json({ error:error.message||'Server error.' }); });

async function start(){await initialiseDatabase();app.listen(port);}
start().catch(error=>{console.error(error);process.exit(1)});
