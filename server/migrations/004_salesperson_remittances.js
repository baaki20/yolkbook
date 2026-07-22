export const id = '004_salesperson_remittances';

export async function up(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS yolkbook_remittances(
      id UUID PRIMARY KEY,
      salesperson_id UUID NOT NULL REFERENCES yolkbook_users(id),
      branch_id UUID NOT NULL REFERENCES yolkbook_branches(id),
      amount NUMERIC(12,2) NOT NULL CHECK(amount > 0),
      method TEXT NOT NULL CHECK(method IN ('Cash','Mobile Money','Bank transfer','Other')),
      note TEXT,
      remitted_at TIMESTAMPTZ NOT NULL,
      recorded_by UUID NOT NULL REFERENCES yolkbook_users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS yolkbook_remittances_salesperson_time
      ON yolkbook_remittances(salesperson_id, branch_id, remitted_at DESC);
    CREATE INDEX IF NOT EXISTS yolkbook_remittances_branch_time
      ON yolkbook_remittances(branch_id, remitted_at DESC);
  `);
}
