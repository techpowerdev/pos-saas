import type { FastifyInstance } from 'fastify';
import type { Database } from '../platform/index.ts';
import { registerCategories } from './categories.ts';
import { registerModifierGroups } from './modifier-groups.ts';
import { registerProductImport } from './product-import.ts';
import { registerProducts } from './products.ts';
import { registerStock } from './stock.ts';

export { recordStockMove } from './stock.ts';

/** ต้องเรียกหลัง registerAccount เพราะใช้ตัวตรวจสิทธิ์ของกลุ่มนั้น */
export function registerCatalog(app: FastifyInstance, database: Database): void {
  registerCategories(app, database);
  registerModifierGroups(app, database);
  registerProducts(app, database);
  registerProductImport(app, database);
  registerStock(app, database);
}
