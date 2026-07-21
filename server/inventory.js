export const EGGS_PER_CRATE = 30;

export function saleEggs({ saleType, quantity }) {
  const count = Number(quantity);
  if (!Number.isInteger(count) || count < 1 || !['crate', 'single'].includes(saleType)) {
    throw new Error('Choose a valid sale type and whole quantity.');
  }
  return saleType === 'crate' ? count * EGGS_PER_CRATE : count;
}

// The oldest received stock is always sold first. This preserves the selling
// price captured with each delivery, even after the business changes its prices.
export function allocateFifo(lots, sale) {
  let remaining = saleEggs(sale);
  const allocations = [];
  for (const lot of lots) {
    if (remaining <= 0) break;
    const available = Number(lot.remaining_eggs);
    if (available <= 0) continue;
    const eggs = Math.min(remaining, available);
    const unitPrice = sale.saleType === 'crate' ? Number(lot.crate_price) / EGGS_PER_CRATE : Number(lot.single_egg_price);
    const unitCost = lot.acquisition_total == null ? null : Number(lot.acquisition_total) / Number(lot.received_eggs);
    allocations.push({ lotId:lot.id, eggs, saleAmount:Number((eggs * unitPrice).toFixed(2)), costAmount:unitCost == null ? null : Number((eggs * unitCost).toFixed(2)) });
    remaining -= eggs;
  }
  if (remaining > 0) throw new Error('This sale exceeds the eggs available in this branch.');
  return allocations;
}
