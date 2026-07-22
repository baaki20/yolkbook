export const canUseApp=user=>Boolean(user?.active)&&!user?.must_change_password;
export const canCreateRecord=(user,record)=>canUseApp(user)&&(user.role!=='salesperson'||record.type==='sale');
export const canAccessBranch=(user,branchId)=>Boolean(user?.is_system_admin)||user?.branch_id===branchId;
export const canManageUser=(actor,target)=>Boolean(actor?.is_system_admin)||actor?.branch_id===target?.branch_id;
export const canAddStock=(user,branchId)=>canUseApp(user)&&user?.role==='admin'&&canAccessBranch(user,branchId);
export const canManageRemittance=(user,remittance)=>canUseApp(user)&&user?.role==='admin'&&canAccessBranch(user,remittance?.branch_id||remittance?.branchId);
export const canEditRecord=(user,record)=>canUseApp(user)&&canAccessBranch(user,record.branchId)&&(user.role!=='salesperson'||(record.type==='sale'&&record.sellerId===user.id));
export const filterDashboardRecords=(records,{branchId='all',sellerId='all',from,to}={})=>records.filter(record=>(branchId==='all'||record.branchId===branchId)&&(sellerId==='all'||record.sellerId===sellerId)&&(!from||record.date>=from)&&(!to||record.date<=to));
