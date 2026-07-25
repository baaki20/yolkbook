export const REMITTANCE_METHODS = ['Cash', 'Mobile Money', 'Bank transfer', 'Other'];

export function remittanceAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? Number(amount.toFixed(2)) : null;
}

export function remittanceDate(value) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? null : date;
}

export function remittanceBalance(collected, remitted) {
  return Number((Number(collected || 0) - Number(remitted || 0)).toFixed(2));
}

export function canHoldRemittanceCustody(user, branchId, hasBranchActivity=false) {
  if (!user) return false;
  return user.is_system_admin ? Boolean(hasBranchActivity) : user.branch_id === branchId;
}

export function remittanceDto(row) {
  return {
    id: row.id,
    custodianId: row.salesperson_id,
    custodianName: row.custodian_name || row.custodian_email,
    custodianEmail: row.custodian_email,
    branchId: row.branch_id,
    branchName: row.branch_name,
    runId: row.run_id,
    amount: Number(row.amount),
    method: row.method,
    note: row.note || '',
    remittedAt: row.remitted_at,
    recordedBy: row.recorded_by,
    recordedByName: row.recorded_by_name || row.recorded_by_email,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
