export const EGGS_PER_CRATE=30;
export const newId=()=>crypto.randomUUID();
export const today=()=>new Date().toISOString().slice(0,10);
export const money=value=>`GH₵${Number(value||0).toLocaleString('en-GH',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
export const saleUnits=record=>Number(record.quantity||0)*(record.saleType==='crate'?EGGS_PER_CRATE:1);
export const crateBreakdown=eggs=>({crates:Math.floor(Math.max(0,eggs)/EGGS_PER_CRATE),eggs:Math.max(0,eggs)%EGGS_PER_CRATE});
export const financialTotals=records=>{const sales=records.filter(record=>record.type==='sale'),expenses=records.filter(record=>record.type==='expense'),revenue=sales.reduce((sum,record)=>sum+Number(record.total||0),0),cash=revenue,costOfGoods=sales.reduce((sum,record)=>sum+Number(record.costOfGoods||0),0),operatingExpense=expenses.filter(record=>record.category!=='Egg stock'&&!record.stockMovementId).reduce((sum,record)=>sum+Number(record.amount||0),0);return{revenue,cash,costOfGoods,operatingExpense,profit:revenue-costOfGoods-operatingExpense};};
export const stockCratesReceived=record=>{if(record?.type!=='expense'||record.category!=='Egg stock')return 0;const crates=Number(record.cratesReceived);if(Number.isInteger(crates)&&crates>0)return crates;const legacyMatch=String(record.description||'').match(/^Stock added:\s*(\d+)\s+crate\(s\)$/i);return legacyMatch?Number(legacyMatch[1]):0;};
export const stockHandlingCheck=(records,targetPerCrate)=>{const target=Math.max(0,Number(targetPerCrate)||0),cratesReceived=records.reduce((sum,record)=>sum+stockCratesReceived(record),0),recorded=records.filter(record=>record.type==='expense'&&['Transport','Salesperson pay'].includes(record.category)).reduce((sum,record)=>sum+Number(record.amount||0),0),expected=Number((cratesReceived*target).toFixed(2));return{cratesReceived,targetPerCrate:target,expected,recorded:Number(recorded.toFixed(2)),difference:Number((recorded-expected).toFixed(2))};};
// The handling audit is cumulative through a date. A dashboard's start date
// and salesperson filter must not hide a delivery that its costs relate to.
export const stockHandlingRecords=(records,{branchId='all',through}={})=>records.filter(record=>(branchId==='all'||record.branchId===branchId)&&(!through||record.date<=through));
