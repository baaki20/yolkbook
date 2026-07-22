export const EGGS_PER_CRATE=30;
export const newId=()=>crypto.randomUUID();
export const today=()=>new Date().toISOString().slice(0,10);
export const money=value=>`GH₵${Number(value||0).toLocaleString('en-GH',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
export const saleUnits=record=>Number(record.quantity||0)*(record.saleType==='crate'?EGGS_PER_CRATE:1);
export const crateBreakdown=eggs=>({crates:Math.floor(Math.max(0,eggs)/EGGS_PER_CRATE),eggs:Math.max(0,eggs)%EGGS_PER_CRATE});
export const financialTotals=records=>{const sales=records.filter(record=>record.type==='sale'),expenses=records.filter(record=>record.type==='expense'),revenue=sales.reduce((sum,record)=>sum+Number(record.total||0),0),cash=revenue,costOfGoods=sales.reduce((sum,record)=>sum+Number(record.costOfGoods||0),0),operatingExpense=expenses.filter(record=>record.category!=='Egg stock'&&!record.stockMovementId).reduce((sum,record)=>sum+Number(record.amount||0),0);return{revenue,cash,costOfGoods,operatingExpense,profit:revenue-costOfGoods-operatingExpense};};
