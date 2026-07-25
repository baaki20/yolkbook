import { Pool } from 'pg';
import bcrypt from 'bcryptjs';
import { migrations } from './migrations/index.js';
import { applyMigrations } from './migrate.js';

const isLocalDatabase = /@(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(process.env.DATABASE_URL || '');
const databaseOptions=process.env.DATABASE_OPTIONS;
export const pool = new Pool({
  connectionString:process.env.DATABASE_URL,
  ssl:isLocalDatabase ? false : { rejectUnauthorized:false },
  ...(databaseOptions ? { options:databaseOptions } : {})
});

async function ensureMainBranch() {
  const name='Main branch';
  const {rows:[created]}=await pool.query(
    `INSERT INTO yolkbook_branches(id,name,stock_eggs)
     VALUES($1,$2,0)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [crypto.randomUUID(),name]
  );
  if(created) return created;
  const {rows:[existing]}=await pool.query(
    'SELECT * FROM yolkbook_branches WHERE lower(btrim(name))=lower(btrim($1)) ORDER BY created_at,id LIMIT 1',
    [name]
  );
  if(!existing) throw new Error('Could not create or find the Main branch.');
  return existing;
}

export async function initialiseDatabase(){
  await applyMigrations(pool,migrations);
  const branch=await ensureMainBranch();
  let {rows:[owner]}=await pool.query(`SELECT * FROM yolkbook_users WHERE role='admin' ORDER BY created_at LIMIT 1`);
  if(!owner&&process.env.INITIAL_ADMIN_EMAIL&&process.env.INITIAL_ADMIN_PASSWORD){
    const id=crypto.randomUUID();
    await pool.query(`INSERT INTO yolkbook_users(id,email,password_hash,role,must_change_password,is_system_admin) VALUES($1,$2,$3,'admin',false,true)`,[id,process.env.INITIAL_ADMIN_EMAIL.toLowerCase(),await bcrypt.hash(process.env.INITIAL_ADMIN_PASSWORD,12)]);
    ({rows:[owner]}=await pool.query('SELECT * FROM yolkbook_users WHERE id=$1',[id]));
  }
  if(!owner) return;
  await pool.query('UPDATE yolkbook_users SET is_system_admin=true WHERE id=$1',[owner.id]);
  await pool.query('UPDATE yolkbook_users SET branch_id=$1 WHERE branch_id IS NULL AND id<>$2',[branch.id,owner.id]);
  await pool.query("UPDATE yolkbook_records SET record=record || jsonb_build_object('sellerId',$1::text,'branchId',$2::text) WHERE NOT record ? 'branchId'",[owner.id,branch.id]);
  await pool.query(`INSERT INTO yolkbook_branch_runs(id,branch_id,run_number,name,status,opened_by) SELECT $1,$2,1,'Opening run','open',$3 WHERE NOT EXISTS(SELECT 1 FROM yolkbook_branch_runs WHERE branch_id=$2)`,[crypto.randomUUID(),branch.id,owner.id]);
  await pool.query(`UPDATE yolkbook_records record SET run_id=run.id,record=record.record || jsonb_build_object('periodId',run.id::text) FROM yolkbook_branch_runs run WHERE record.run_id IS NULL AND run.status='open' AND record.record->>'branchId'=run.branch_id::text`);
}
