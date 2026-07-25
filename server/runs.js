export const RUN_STATUS = { OPEN:'open', CLOSED:'closed' };

export function runLabel(number) {
  return `Run ${Number(number) || 1}`;
}

export function runDto(row) {
  if (!row) return null;
  return {
    id:row.id,
    branchId:row.branch_id,
    branchName:row.branch_name,
    number:Number(row.run_number),
    name:row.name || runLabel(row.run_number),
    status:row.status,
    openedAt:row.opened_at,
    openedBy:row.opened_by,
    closedAt:row.closed_at,
    closedBy:row.closed_by,
    closeSummary:row.close_summary || null,
    remainingEggs:Number(row.remaining_eggs || 0),
    collected:Number(row.collected || 0),
    remitted:Number(row.remitted || 0),
    outstanding:Number(row.outstanding || 0),
    revenue:Number(row.revenue || 0),
    costOfGoods:Number(row.cost_of_goods || 0),
    operatingExpense:Number(row.operating_expense || 0),
    netProfit:Number(row.net_profit || 0),
    recordCount:Number(row.record_count || 0)
  };
}

export function runCloseBlockers({ remainingEggs=0, outstanding=0 } = {}) {
  const eggs=Math.max(0,Number(remainingEggs)||0);
  const cash=Math.max(0,Number(outstanding)||0);
  const blockers=[];
  if (eggs) blockers.push({type:'stock',eggs,message:`${eggs} egg${eggs===1?' is':'s are'} still in this run. Sell or write them off before closing.`});
  if (cash>.00001) blockers.push({type:'cash',amount:Number(cash.toFixed(2)),message:`GH₵${cash.toFixed(2)} is still with team members. Record the full handover before closing.`});
  return blockers;
}

export function canReopenRun({ nextRunStatus, nextRunHasActivity=false } = {}) {
  return !nextRunStatus || (nextRunStatus===RUN_STATUS.OPEN && !nextRunHasActivity);
}
