const migrationTable = `
  CREATE TABLE IF NOT EXISTS yolkbook_schema_migrations(
    id TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`;

export function validateMigrations(migrations) {
  const ids = migrations.map(migration => migration.id);
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) throw new Error('Migration IDs must be present and unique.');
  if (ids.join('|') !== [...ids].sort().join('|')) throw new Error('Migrations must be ordered by ID.');
}

export async function applyMigrations(pool, migrations) {
  validateMigrations(migrations);
  await pool.query(migrationTable);
  const { rows } = await pool.query('SELECT id FROM yolkbook_schema_migrations');
  const applied = new Set(rows.map(row => row.id));

  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await migration.up(client);
      await client.query('INSERT INTO yolkbook_schema_migrations(id) VALUES($1)', [migration.id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${migration.id} failed: ${error.message}`, { cause:error });
    } finally {
      client.release();
    }
  }
}
