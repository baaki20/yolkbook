export const id = '005_stock_handling_target';

export async function up(db) {
  await db.query(`
    ALTER TABLE yolkbook_price_settings
      ADD COLUMN IF NOT EXISTS stock_handling_per_crate NUMERIC(12,2) NOT NULL DEFAULT 10
      CHECK(stock_handling_per_crate >= 0);
  `);
}
