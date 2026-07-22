import * as initialSchema from './001_initial_schema.js';
import * as userProfiles from './002_user_profiles.js';
import * as inventoryLotsAndPrices from './003_inventory_lots_and_prices.js';
import * as salespersonRemittances from './004_salesperson_remittances.js';

export const migrations = [initialSchema, userProfiles, inventoryLotsAndPrices, salespersonRemittances];
