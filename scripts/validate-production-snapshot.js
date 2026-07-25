import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { applyMigrations } from '../server/migrate.js';
import { migrations } from '../server/migrations/index.js';

const productionUrl=process.env.PRODUCTION_DATABASE_URL;
const localUrl=process.env.DATABASE_URL;
const schema=process.env.VALIDATION_SCHEMA||`yolkbook_prod_validation_${new Date().toISOString().slice(0,10).replaceAll('-','')}_${randomUUID().slice(0,8)}`;
const applyPending=process.argv.includes('--apply-pending');
const isLocalDatabase=url=>/@(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(url||'');
const quoteIdentifier=value=>`"${value.replaceAll('"','""')}"`;
const baselineMigrations=migrations.filter(migration=>migration.id<='004_salesperson_remittances');
const copyPlan=[
  ['yolkbook_branches',['id','name','stock_eggs','active','created_at']],
  ['yolkbook_users',['id','email','password_hash','role','must_change_password','active','created_at','branch_id','is_system_admin','full_name','phone']],
  ['yolkbook_stock_movements',['id','branch_id','crates','cost','note','created_by','created_at']],
  ['yolkbook_records',['id','record','created_at']],
  ['yolkbook_price_settings',['id','crate_price','single_egg_price','updated_at']],
  ['yolkbook_inventory_lots',['id','branch_id','stock_movement_id','received_eggs','remaining_eggs','acquisition_total','crate_price','single_egg_price','note','created_by','received_at']],
  ['yolkbook_sale_allocations',['id','sale_record_id','lot_id','eggs','sale_amount','cost_amount','created_at']],
  ['yolkbook_remittances',['id','salesperson_id','branch_id','amount','method','note','remitted_at','recorded_by','created_at','updated_at']]
];

if(!productionUrl) throw new Error('PRODUCTION_DATABASE_URL must be configured.');
if(!localUrl||!isLocalDatabase(localUrl)) throw new Error('DATABASE_URL must point to a local PostgreSQL database.');
if(!/^[a-z][a-z0-9_]*$/i.test(schema)) throw new Error('VALIDATION_SCHEMA may contain only letters, numbers, and underscores.');

const production=new Pool({connectionString:productionUrl,ssl:{rejectUnauthorized:false},max:1});
const localAdmin=new Pool({connectionString:localUrl,ssl:false,max:1});
const local=new Pool({connectionString:localUrl,ssl:false,options:`-c search_path=${schema}`,max:1});
let schemaCreated=false;

async function countRows(db,table) {
  const {rows:[row]}=await db.query(`SELECT COUNT(*) count FROM ${table}`);
  return Number(row.count);
}

try {
  const {rows:[existing]}=await localAdmin.query('SELECT EXISTS(SELECT 1 FROM information_schema.schemata WHERE schema_name=$1) present',[schema]);
  if(existing.present) throw new Error(`Validation schema ${schema} already exists. Choose another VALIDATION_SCHEMA instead of overwriting it.`);
  await localAdmin.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
  schemaCreated=true;
  await applyMigrations(local,baselineMigrations);
  // Migration 003 supplies a default price row for fresh installations. The
  // snapshot must replace it with production's actual price setting.
  await local.query('DELETE FROM yolkbook_price_settings');

  const source=await production.connect();
  const copied={};
  try {
    await source.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    for(const [table,columns] of copyPlan) {
      const {rows}=await source.query(`SELECT ${columns.join(',')} FROM ${table}`);
      for(const row of rows) {
        const placeholders=columns.map((_,index)=>`$${index+1}`).join(',');
        await local.query(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${placeholders})`,columns.map(column=>row[column]));
      }
      copied[table]={production:rows.length,local:await countRows(local,table)};
      if(copied[table].production!==copied[table].local) throw new Error(`${table} row count did not match the production snapshot.`);
    }
    await source.query('COMMIT');
  } catch(error) {
    await source.query('ROLLBACK').catch(()=>{});
    throw error;
  } finally {
    source.release();
  }

  if(applyPending) await applyMigrations(local,migrations);
  const {rows:[runs]}=await local.query(`SELECT COUNT(*) count FROM ${schema}.yolkbook_branch_runs`).catch(()=>({rows:[{count:0}]}));
  const {rows:[unassignedRecords]}=await local.query(`SELECT COUNT(*) count FROM yolkbook_records WHERE run_id IS NULL`).catch(()=>({rows:[{count:0}]}));
  console.log(JSON.stringify({
    schema,
    pendingMigrationsApplied:applyPending,
    copied,
    openingRuns:Number(runs.count),
    recordsWithoutRun:Number(unassignedRecords.count)
  },null,2));
} catch(error) {
  if(schemaCreated) await localAdmin.query(`DROP SCHEMA ${quoteIdentifier(schema)} CASCADE`).catch(()=>{});
  throw error;
} finally {
  await Promise.all([production.end(),local.end(),localAdmin.end()]);
}
