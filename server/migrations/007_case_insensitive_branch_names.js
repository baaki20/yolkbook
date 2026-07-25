export const id = '007_case_insensitive_branch_names';

// Branch names are identifiers in the UI. PostgreSQL's ordinary UNIQUE
// constraint is case-sensitive, so "Main Branch" and "Main branch" could
// previously coexist. Preserve any legacy branch that has data by giving the
// later duplicate a clearly marked unique name before enforcing the rule.
export async function up(db) {
  const {rows:duplicates}=await db.query(`
    SELECT lower(btrim(name)) normalized_name
    FROM yolkbook_branches
    GROUP BY lower(btrim(name))
    HAVING COUNT(*)>1
  `);
  for(const duplicate of duplicates) {
    const {rows:branches}=await db.query(`
      SELECT id,name FROM yolkbook_branches
      WHERE lower(btrim(name))=$1
      ORDER BY created_at,id
    `,[duplicate.normalized_name]);
    for(const branch of branches.slice(1)) {
      const legacyName=`${branch.name} (legacy ${String(branch.id).slice(0,8)})`;
      await db.query('UPDATE yolkbook_branches SET name=$1 WHERE id=$2',[legacyName,branch.id]);
    }
  }
  await db.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS yolkbook_branches_name_case_insensitive
      ON yolkbook_branches(lower(btrim(name)));
  `);
}
