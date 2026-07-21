import { randomUUID } from 'node:crypto';

export const id = '003_inventory_lots_and_prices';

export async function up(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS yolkbook_price_settings(
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      crate_price NUMERIC(12,2) NOT NULL CHECK(crate_price > 0),
      single_egg_price NUMERIC(12,2) NOT NULL CHECK(single_egg_price > 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO yolkbook_price_settings(id,crate_price,single_egg_price) VALUES(1,65,2.5) ON CONFLICT(id) DO NOTHING;
    CREATE TABLE IF NOT EXISTS yolkbook_inventory_lots(
      id UUID PRIMARY KEY,
      branch_id UUID NOT NULL REFERENCES yolkbook_branches(id),
      stock_movement_id UUID REFERENCES yolkbook_stock_movements(id),
      received_eggs INTEGER NOT NULL CHECK(received_eggs > 0),
      remaining_eggs INTEGER NOT NULL CHECK(remaining_eggs >= 0 AND remaining_eggs <= received_eggs),
      acquisition_total NUMERIC(12,2),
      crate_price NUMERIC(12,2) NOT NULL CHECK(crate_price > 0),
      single_egg_price NUMERIC(12,2) NOT NULL CHECK(single_egg_price > 0),
      note TEXT,
      created_by UUID REFERENCES yolkbook_users(id),
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS yolkbook_inventory_lots_fifo ON yolkbook_inventory_lots(branch_id,received_at,id) WHERE remaining_eggs > 0;
    CREATE TABLE IF NOT EXISTS yolkbook_sale_allocations(
      id UUID PRIMARY KEY,
      sale_record_id UUID NOT NULL REFERENCES yolkbook_records(id) ON DELETE CASCADE,
      lot_id UUID NOT NULL REFERENCES yolkbook_inventory_lots(id),
      eggs INTEGER NOT NULL CHECK(eggs > 0),
      sale_amount NUMERIC(12,2) NOT NULL,
      cost_amount NUMERIC(12,2),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  // Existing installations used a branch total. Preserve only the unsold balance
  // as a legacy lot so the new FIFO ledger starts with the correct availability.
  const { rows } = await db.query(`
    SELECT b.id, GREATEST(b.stock_eggs - COALESCE(s.sold,0),0)::INTEGER available
    FROM yolkbook_branches b
    LEFT JOIN (
      SELECT record->>'branchId' branch_id,
        SUM(CASE WHEN record->>'saleType'='crate' THEN 30 ELSE 1 END * COALESCE((record->>'quantity')::INTEGER,0)) sold
      FROM yolkbook_records WHERE record->>'type'='sale' GROUP BY record->>'branchId'
    ) s ON s.branch_id=b.id::text
    WHERE b.stock_eggs > 0
  `);
  for (const branch of rows) {
    if (Number(branch.available) > 0) await db.query(
      `INSERT INTO yolkbook_inventory_lots(id,branch_id,received_eggs,remaining_eggs,crate_price,single_egg_price,note)
       VALUES($1,$2,$3,$3,65,2.5,'Legacy inventory balance')`,
      [randomUUID(),branch.id,Number(branch.available)]
    );
  }
}
