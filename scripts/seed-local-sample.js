import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { pool } from '../server/database.js';
import { applyMigrations } from '../server/migrate.js';
import { migrations } from '../server/migrations/index.js';
import { allocateFifo, EGGS_PER_CRATE } from '../server/inventory.js';

const isLocalDatabase = /@(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(process.env.DATABASE_URL || '');
const demoPassword = 'YolkbookDemo2026!';
const sampleBranchNames = ['Sample · East Legon', 'Sample · Adabraka', 'Sample · Taifa'];

const at = (date, time) => `${date}T${time}:00.000Z`;

const samples = [
  {
    name: 'Sample · East Legon',
    salesperson: { fullName: 'Ama Mensah', email: 'sample.ama@yolkbook.test', phone: '024 555 0101' },
    stock: [
      { date: '2026-07-07', time: '08:15', crates: 4, cost: 200, cratePrice: 65, singleEggPrice: 2.5, note: 'Monday farm delivery' },
      { date: '2026-07-18', time: '08:45', crates: 3, cost: 165, cratePrice: 75, singleEggPrice: 3, note: 'Mid-month restock at new price' }
    ],
    sales: [
      { date: '2026-07-08', time: '10:20', saleType: 'single', quantity: 18, customer: 'Mabel — hostel order', method: 'Mobile Money' },
      { date: '2026-07-10', time: '12:05', saleType: 'crate', quantity: 1, customer: 'Auntie Rose provision shop', method: 'Cash' },
      { date: '2026-07-13', time: '17:10', saleType: 'single', quantity: 30, customer: 'Kofi — office breakfast', method: 'Mobile Money' },
      { date: '2026-07-19', time: '09:40', saleType: 'crate', quantity: 2, customer: 'Unity Chop Bar', method: 'Bank transfer' },
      { date: '2026-07-22', time: '16:25', saleType: 'single', quantity: 20, customer: 'Walk-in customers', method: 'Cash' }
    ],
    expenses: [
      { date: '2026-07-07', time: '09:00', category: 'Transport', amount: 20, description: 'Farm delivery and loading', method: 'Cash' },
      { date: '2026-07-07', time: '18:00', category: 'Salesperson pay', amount: 20, description: 'Week-one sales allowance', method: 'Mobile Money' },
      { date: '2026-07-16', time: '13:30', category: 'Packaging', amount: 12, description: 'Egg trays and carrier bags', method: 'Cash' },
      { date: '2026-07-21', time: '07:45', category: 'Market fee', amount: 5, description: 'Daily stall fee', method: 'Cash' }
    ],
    remittances: [
      { date: '2026-07-13', time: '18:15', amount: 120, method: 'Cash', note: 'First-week handover' },
      { date: '2026-07-20', time: '17:30', amount: 160, method: 'Mobile Money', note: 'Weekend sales handover' },
      { date: '2026-07-22', time: '18:05', amount: 40, method: 'Cash', note: 'Partial day close' }
    ]
  },
  {
    name: 'Sample · Adabraka',
    salesperson: { fullName: 'Kwame Asante', email: 'sample.kwame@yolkbook.test', phone: '020 555 0102' },
    stock: [
      { date: '2026-07-09', time: '07:50', crates: 5, cost: 250, cratePrice: 65, singleEggPrice: 2.5, note: 'Weekly farm delivery' },
      { date: '2026-07-21', time: '08:30', crates: 2, cost: 110, cratePrice: 70, singleEggPrice: 2.75, note: 'Small replenishment batch' }
    ],
    sales: [
      { date: '2026-07-10', time: '08:50', saleType: 'crate', quantity: 1, customer: 'Amina Foods', method: 'Bank transfer' },
      { date: '2026-07-12', time: '11:15', saleType: 'single', quantity: 18, customer: 'Neighbourhood walk-ins', method: 'Cash' },
      { date: '2026-07-15', time: '14:40', saleType: 'crate', quantity: 2, customer: 'Mawuli Catering', method: 'Mobile Money' },
      { date: '2026-07-22', time: '10:10', saleType: 'crate', quantity: 2, customer: 'Eden School kitchen', method: 'Bank transfer' },
      { date: '2026-07-23', time: '16:50', saleType: 'single', quantity: 6, customer: 'Evening walk-ins', method: 'Cash' }
    ],
    expenses: [
      { date: '2026-07-09', time: '08:20', category: 'Transport', amount: 35, description: 'Farm delivery and unloading', method: 'Cash' },
      { date: '2026-07-11', time: '17:30', category: 'Salesperson pay', amount: 35, description: 'Weekly sales allowance', method: 'Mobile Money' },
      { date: '2026-07-17', time: '12:10', category: 'Packaging', amount: 8, description: 'Replacement egg trays', method: 'Cash' },
      { date: '2026-07-22', time: '07:30', category: 'Market fee', amount: 5, description: 'Daily stall fee', method: 'Cash' }
    ],
    remittances: [
      { date: '2026-07-16', time: '18:10', amount: 250, method: 'Mobile Money', note: 'Mid-month handover' },
      { date: '2026-07-23', time: '18:20', amount: 80, method: 'Cash', note: 'Cash held after close' }
    ]
  },
  {
    name: 'Sample · Taifa',
    salesperson: { fullName: 'Esi Kwarteng', email: 'sample.esi@yolkbook.test', phone: '027 555 0103' },
    stock: [
      { date: '2026-07-11', time: '08:10', crates: 4, cost: 200, cratePrice: 65, singleEggPrice: 2.5, note: 'Opening stock delivery' },
      { date: '2026-07-20', time: '08:20', crates: 2, cost: 110, cratePrice: 75, singleEggPrice: 3, note: 'Price-change restock' }
    ],
    sales: [
      { date: '2026-07-12', time: '09:15', saleType: 'single', quantity: 24, customer: 'Saturday walk-ins', method: 'Cash' },
      { date: '2026-07-14', time: '12:30', saleType: 'crate', quantity: 1, customer: "Nana's Kitchen", method: 'Mobile Money' },
      { date: '2026-07-17', time: '15:05', saleType: 'single', quantity: 38, customer: 'Estate residents', method: 'Cash' },
      { date: '2026-07-21', time: '11:40', saleType: 'crate', quantity: 1, customer: 'Royal Events', method: 'Bank transfer' },
      { date: '2026-07-24', time: '10:05', saleType: 'single', quantity: 12, customer: 'Morning walk-ins', method: 'Mobile Money' }
    ],
    expenses: [
      { date: '2026-07-11', time: '08:45', category: 'Transport', amount: 30, description: 'Delivery transport and loading', method: 'Cash' },
      { date: '2026-07-12', time: '18:15', category: 'Salesperson pay', amount: 30, description: 'Weekly sales allowance', method: 'Mobile Money' },
      { date: '2026-07-18', time: '10:20', category: 'Packaging', amount: 6, description: 'Paper egg carriers', method: 'Cash' },
      { date: '2026-07-23', time: '07:40', category: 'Utilities', amount: 10, description: 'Mobile money charging and stall light', method: 'Cash' }
    ],
    remittances: [
      { date: '2026-07-18', time: '18:30', amount: 200, method: 'Bank transfer', note: 'First remittance' },
      { date: '2026-07-24', time: '18:00', amount: 80, method: 'Mobile Money', note: 'Week close handover' }
    ]
  }
];

function recordTimestamp({ date, time }) {
  return at(date, time);
}

async function addStock(client, branch, runId, ownerId, stock) {
  const movementId = randomUUID();
  const lotId = randomUUID();
  const recordId = randomUUID();
  const timestamp = recordTimestamp(stock);
  const eggs = stock.crates * EGGS_PER_CRATE;

  await client.query(
    `INSERT INTO yolkbook_stock_movements(id,branch_id,run_id,crates,cost,note,created_by,created_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [movementId, branch.id, runId, stock.crates, stock.cost, stock.note, ownerId, timestamp]
  );
  await client.query(
    `INSERT INTO yolkbook_inventory_lots(id,branch_id,run_id,stock_movement_id,received_eggs,remaining_eggs,acquisition_total,crate_price,single_egg_price,note,created_by,received_at)
     VALUES($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11)`,
    [lotId, branch.id, runId, movementId, eggs, stock.cost, stock.cratePrice, stock.singleEggPrice, stock.note, ownerId, timestamp]
  );
  await client.query('UPDATE yolkbook_branches SET stock_eggs=stock_eggs+$1 WHERE id=$2', [eggs, branch.id]);
  const record = {
    id: recordId,
    type: 'expense',
    date: stock.date,
    timestamp,
    category: 'Egg stock',
    description: `Stock added: ${stock.crates} crate(s)`,
    cratesReceived: stock.crates,
    amount: stock.cost,
    method: '',
    branchId: branch.id,
    sellerId: ownerId,
    note: stock.note,
    stockMovementId: movementId,
    periodId: runId
  };
  await client.query('INSERT INTO yolkbook_records(id,run_id,record,created_at) VALUES($1,$2,$3,$4)', [recordId, runId, record, timestamp]);
}

async function addSale(client, branch, runId, salespersonId, sale) {
  const timestamp = recordTimestamp(sale);
  const { rows: lots } = await client.query(
    'SELECT * FROM yolkbook_inventory_lots WHERE branch_id=$1 AND run_id=$2 AND remaining_eggs>0 ORDER BY received_at,id FOR UPDATE',
    [branch.id, runId]
  );
  const allocations = allocateFifo(lots, sale);
  const total = Number(allocations.reduce((sum, allocation) => sum + allocation.saleAmount, 0).toFixed(2));
  const costOfGoods = Number(allocations.reduce((sum, allocation) => sum + (allocation.costAmount || 0), 0).toFixed(2));
  const id = randomUUID();
  const record = {
    id,
    type: 'sale',
    date: sale.date,
    timestamp,
    customer: sale.customer,
    saleType: sale.saleType,
    quantity: sale.quantity,
    method: sale.method,
    notes: 'Sample local data',
    branchId: branch.id,
    sellerId: salespersonId,
    total,
    received: total,
    costOfGoods,
    priceSource: 'fifo-lots',
    periodId: runId
  };
  await client.query('INSERT INTO yolkbook_records(id,run_id,record,created_at) VALUES($1,$2,$3,$4)', [id, runId, record, timestamp]);
  for (const allocation of allocations) {
    await client.query('UPDATE yolkbook_inventory_lots SET remaining_eggs=remaining_eggs-$1 WHERE id=$2', [allocation.eggs, allocation.lotId]);
    await client.query(
      'INSERT INTO yolkbook_sale_allocations(id,sale_record_id,lot_id,eggs,sale_amount,cost_amount,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [randomUUID(), id, allocation.lotId, allocation.eggs, allocation.saleAmount, allocation.costAmount, timestamp]
    );
  }
}

async function addExpense(client, branch, runId, ownerId, expense) {
  const id = randomUUID();
  const timestamp = recordTimestamp(expense);
  const record = {
    id,
    type: 'expense',
    date: expense.date,
    timestamp,
    category: expense.category,
    description: expense.description,
    amount: expense.amount,
    method: expense.method,
    branchId: branch.id,
    sellerId: ownerId,
    note: 'Sample local data',
    periodId: runId
  };
  await client.query('INSERT INTO yolkbook_records(id,run_id,record,created_at) VALUES($1,$2,$3,$4)', [id, runId, record, timestamp]);
}

async function addRemittance(client, branch, runId, salespersonId, ownerId, remittance) {
  const timestamp = recordTimestamp(remittance);
  await client.query(
    `INSERT INTO yolkbook_remittances(id,salesperson_id,branch_id,run_id,amount,method,note,remitted_at,recorded_by,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$8,$8)`,
    [randomUUID(), salespersonId, branch.id, runId, remittance.amount, remittance.method, remittance.note, timestamp, ownerId]
  );
}

async function seed() {
  if (!isLocalDatabase) throw new Error('Refusing to seed: DATABASE_URL must point to localhost, 127.0.0.1, or ::1.');

  await applyMigrations(pool, migrations);
  const { rows: existing } = await pool.query('SELECT name FROM yolkbook_branches WHERE name=ANY($1::text[])', [sampleBranchNames]);
  if (existing.length) {
    console.log(`Sample data already exists (${existing.map(branch => branch.name).join(', ')}). No records were changed.`);
    return;
  }
  const { rows: [owner] } = await pool.query("SELECT id FROM yolkbook_users WHERE is_system_admin=true AND active=true ORDER BY created_at LIMIT 1");
  if (!owner) throw new Error('Create or sign in with a system-admin account before adding sample data.');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const sample of samples) {
      const branch = { id: randomUUID(), name: sample.name };
      const salespersonId = randomUUID();
      const passwordHash = await bcrypt.hash(demoPassword, 12);
      await client.query('INSERT INTO yolkbook_branches(id,name,stock_eggs,active) VALUES($1,$2,0,true)', [branch.id, branch.name]);
      const runId=randomUUID();
      await client.query("INSERT INTO yolkbook_branch_runs(id,branch_id,run_number,name,status,opened_by) VALUES($1,$2,1,'Sample run','open',$3)",[runId,branch.id,owner.id]);
      await client.query(
        `INSERT INTO yolkbook_users(id,email,full_name,phone,password_hash,role,branch_id,must_change_password,active,is_system_admin)
         VALUES($1,$2,$3,$4,$5,'salesperson',$6,false,true,false)`,
        [salespersonId, sample.salesperson.email, sample.salesperson.fullName, sample.salesperson.phone, passwordHash, branch.id]
      );
      for (const stock of sample.stock) await addStock(client, branch, runId, owner.id, stock);
      for (const sale of sample.sales) await addSale(client, branch, runId, salespersonId, sale);
      for (const expense of sample.expenses) await addExpense(client, branch, runId, owner.id, expense);
      for (const remittance of sample.remittances) await addRemittance(client, branch, runId, salespersonId, owner.id, remittance);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  const { rows } = await pool.query(`
    SELECT b.name,
      COUNT(*) FILTER (WHERE r.record->>'type'='sale')::int sales,
      COALESCE(SUM(CASE WHEN r.record->>'type'='sale' THEN NULLIF(r.record->>'total','')::numeric ELSE 0 END),0) revenue,
      COALESCE(SUM(CASE WHEN r.record->>'type'='sale' THEN NULLIF(r.record->>'costOfGoods','')::numeric ELSE 0 END),0) sold_stock_cost,
      COALESCE(SUM(CASE WHEN r.record->>'type'='expense' AND r.record->>'category'<>'Egg stock' AND NOT (r.record ? 'stockMovementId') THEN NULLIF(r.record->>'amount','')::numeric ELSE 0 END),0) operating_expenses,
      COALESCE((SELECT SUM(amount) FROM yolkbook_remittances h WHERE h.branch_id=b.id),0) remitted,
      COALESCE((SELECT SUM(remaining_eggs) FROM yolkbook_inventory_lots l WHERE l.branch_id=b.id),0)::int eggs_remaining
    FROM yolkbook_branches b
    LEFT JOIN yolkbook_records r ON r.record->>'branchId'=b.id::text
    WHERE b.name=ANY($1::text[])
    GROUP BY b.id,b.name
    ORDER BY b.name
  `, [sampleBranchNames]);
  console.table(rows.map(row => ({
    branch: row.name,
    sales: Number(row.sales),
    revenue: Number(row.revenue),
    soldStockCost: Number(row.sold_stock_cost),
    operatingExpenses: Number(row.operating_expenses),
    netProfit: Number((Number(row.revenue) - Number(row.sold_stock_cost) - Number(row.operating_expenses)).toFixed(2)),
    remitted: Number(row.remitted),
    eggsRemaining: Number(row.eggs_remaining)
  })));
  console.log(`Sample team accounts use ${demoPassword} (local database only).`);
}

seed()
  .catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
