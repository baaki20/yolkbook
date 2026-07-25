import { randomUUID } from 'node:crypto';

export const id = '006_branch_stock_runs';

// A run is a branch-level stock cycle. Existing branch data belongs to one
// opening run, so this migration is additive and never rewrites amounts or
// prices already recorded in the ledger.
export async function up(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS yolkbook_branch_runs(
      id UUID PRIMARY KEY,
      branch_id UUID NOT NULL REFERENCES yolkbook_branches(id),
      run_number INTEGER NOT NULL CHECK(run_number > 0),
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
      opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      opened_by UUID REFERENCES yolkbook_users(id),
      closed_at TIMESTAMPTZ,
      closed_by UUID REFERENCES yolkbook_users(id),
      close_summary JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(branch_id,run_number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS yolkbook_branch_runs_one_open
      ON yolkbook_branch_runs(branch_id) WHERE status='open';
    CREATE INDEX IF NOT EXISTS yolkbook_branch_runs_branch_history
      ON yolkbook_branch_runs(branch_id,run_number DESC);

    ALTER TABLE yolkbook_records ADD COLUMN IF NOT EXISTS run_id UUID REFERENCES yolkbook_branch_runs(id);
    ALTER TABLE yolkbook_stock_movements ADD COLUMN IF NOT EXISTS run_id UUID REFERENCES yolkbook_branch_runs(id);
    ALTER TABLE yolkbook_inventory_lots ADD COLUMN IF NOT EXISTS run_id UUID REFERENCES yolkbook_branch_runs(id);
    ALTER TABLE yolkbook_remittances ADD COLUMN IF NOT EXISTS run_id UUID REFERENCES yolkbook_branch_runs(id);

    CREATE INDEX IF NOT EXISTS yolkbook_records_run_time ON yolkbook_records(run_id,created_at);
    CREATE INDEX IF NOT EXISTS yolkbook_stock_movements_run_time ON yolkbook_stock_movements(run_id,created_at);
    CREATE INDEX IF NOT EXISTS yolkbook_inventory_lots_run_fifo ON yolkbook_inventory_lots(run_id,received_at,id) WHERE remaining_eggs>0;
    CREATE INDEX IF NOT EXISTS yolkbook_remittances_run_time ON yolkbook_remittances(run_id,remitted_at DESC);

    CREATE TABLE IF NOT EXISTS yolkbook_stock_writeoffs(
      id UUID PRIMARY KEY,
      run_id UUID NOT NULL REFERENCES yolkbook_branch_runs(id),
      branch_id UUID NOT NULL REFERENCES yolkbook_branches(id),
      record_id UUID NOT NULL REFERENCES yolkbook_records(id),
      eggs INTEGER NOT NULL CHECK(eggs > 0),
      cost_amount NUMERIC(12,2) NOT NULL CHECK(cost_amount >= 0),
      reason TEXT NOT NULL,
      recorded_by UUID NOT NULL REFERENCES yolkbook_users(id),
      written_off_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS yolkbook_stock_writeoff_allocations(
      id UUID PRIMARY KEY,
      writeoff_id UUID NOT NULL REFERENCES yolkbook_stock_writeoffs(id) ON DELETE CASCADE,
      lot_id UUID NOT NULL REFERENCES yolkbook_inventory_lots(id),
      eggs INTEGER NOT NULL CHECK(eggs > 0),
      cost_amount NUMERIC(12,2) NOT NULL CHECK(cost_amount >= 0)
    );
    CREATE INDEX IF NOT EXISTS yolkbook_stock_writeoffs_run_time
      ON yolkbook_stock_writeoffs(run_id,written_off_at DESC);
  `);

  const { rows:branches }=await db.query(`
    SELECT b.id,COALESCE(owner.id,NULL) opened_by
    FROM yolkbook_branches b
    LEFT JOIN LATERAL (
      SELECT id FROM yolkbook_users WHERE is_system_admin=true ORDER BY created_at LIMIT 1
    ) owner ON true
    WHERE NOT EXISTS(SELECT 1 FROM yolkbook_branch_runs run WHERE run.branch_id=b.id)
  `);
  for (const branch of branches) {
    const runId=randomUUID();
    await db.query(
      `INSERT INTO yolkbook_branch_runs(id,branch_id,run_number,name,status,opened_by)
       VALUES($1,$2,1,'Opening run','open',$3)`,
      [runId,branch.id,branch.opened_by]
    );
    await db.query(`UPDATE yolkbook_records SET run_id=$1::uuid,record=record || jsonb_build_object('periodId',($1::uuid)::text) WHERE run_id IS NULL AND record->>'branchId'=$2::text`,[runId,branch.id]);
    await db.query('UPDATE yolkbook_stock_movements SET run_id=$1 WHERE run_id IS NULL AND branch_id=$2',[runId,branch.id]);
    await db.query('UPDATE yolkbook_inventory_lots SET run_id=$1 WHERE run_id IS NULL AND branch_id=$2',[runId,branch.id]);
    await db.query('UPDATE yolkbook_remittances SET run_id=$1 WHERE run_id IS NULL AND branch_id=$2',[runId,branch.id]);
  }
}
