export const id = '001_initial_schema';

export async function up(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS yolkbook_branches(
      id UUID PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      stock_eggs INTEGER NOT NULL DEFAULT 0 CHECK(stock_eggs >= 0),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS yolkbook_users(
      id UUID PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','salesperson')),
      must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE yolkbook_users ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES yolkbook_branches(id);
    ALTER TABLE yolkbook_users ADD COLUMN IF NOT EXISTS is_system_admin BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE TABLE IF NOT EXISTS yolkbook_stock_movements(
      id UUID PRIMARY KEY,
      branch_id UUID NOT NULL REFERENCES yolkbook_branches(id),
      crates INTEGER NOT NULL CHECK(crates > 0),
      cost NUMERIC(12,2),
      note TEXT,
      created_by UUID NOT NULL REFERENCES yolkbook_users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS yolkbook_records(
      id UUID PRIMARY KEY,
      record JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}
