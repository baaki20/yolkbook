import * as initialSchema from './001_initial_schema.js';
import * as userProfiles from './002_user_profiles.js';
import * as inventoryLotsAndPrices from './003_inventory_lots_and_prices.js';
import * as salespersonRemittances from './004_salesperson_remittances.js';
import * as stockHandlingTarget from './005_stock_handling_target.js';
import * as branchStockRuns from './006_branch_stock_runs.js';
import * as caseInsensitiveBranchNames from './007_case_insensitive_branch_names.js';

export const migrations = [initialSchema, userProfiles, inventoryLotsAndPrices, salespersonRemittances,stockHandlingTarget,branchStockRuns,caseInsensitiveBranchNames];
