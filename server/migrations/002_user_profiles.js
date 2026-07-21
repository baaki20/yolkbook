export const id = '002_user_profiles';

// Profile details are optional at the database level so an existing seeded
// owner account can be migrated safely. New team accounts are required to
// provide both values by the user API.
export async function up(db) {
  await db.query(`
    ALTER TABLE yolkbook_users ADD COLUMN IF NOT EXISTS full_name TEXT;
    ALTER TABLE yolkbook_users ADD COLUMN IF NOT EXISTS phone TEXT;
  `);
}
