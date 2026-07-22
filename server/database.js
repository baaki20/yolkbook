import { Pool } from 'pg';
import bcrypt from 'bcryptjs';
import { migrations } from './migrations/index.js';
import { applyMigrations } from './migrate.js';

const isLocalDatabase = /@(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(process.env.DATABASE_URL || '');
export const pool = new Pool({
  connectionString:process.env.DATABASE_URL,
  ssl:isLocalDatabase ? false : { rejectUnauthorized:false }
});
export async function initialiseDatabase(){await applyMigrations(pool,migrations);const {rows:[branch]}=await pool.query(`INSERT INTO yolkbook_branches(id,name,stock_eggs) VALUES($1,'Main branch',0) ON CONFLICT(name) DO UPDATE SET name=EXCLUDED.name RETURNING *`,[crypto.randomUUID()]);let {rows:[owner]}=await pool.query(`SELECT * FROM yolkbook_users WHERE role='admin' ORDER BY created_at LIMIT 1`);if(!owner&&process.env.INITIAL_ADMIN_EMAIL&&process.env.INITIAL_ADMIN_PASSWORD){const id=crypto.randomUUID();await pool.query(`INSERT INTO yolkbook_users(id,email,password_hash,role,must_change_password,is_system_admin) VALUES($1,$2,$3,'admin',false,true)`,[id,process.env.INITIAL_ADMIN_EMAIL.toLowerCase(),await bcrypt.hash(process.env.INITIAL_ADMIN_PASSWORD,12)]);({rows:[owner]}=await pool.query('SELECT * FROM yolkbook_users WHERE id=$1',[id]));}if(owner){await pool.query('UPDATE yolkbook_users SET is_system_admin=true WHERE id=$1',[owner.id]);await pool.query('UPDATE yolkbook_users SET branch_id=$1 WHERE branch_id IS NULL AND id<>$2',[branch.id,owner.id]);await pool.query("UPDATE yolkbook_records SET record=record || jsonb_build_object('sellerId',$1::text,'branchId',$2::text) WHERE NOT record ? 'branchId'",[owner.id,branch.id]);}}
