import { expect, it } from 'vitest';
import type { LocalStock } from '../sync/index.ts';
import { addToCart } from './cart.ts';
import type { Product } from './catalog.ts';
import { lowOnHand, oversoldOnHand, oversoldText } from './stock.ts';

const product = (id: string, change: Partial<Product> = {}): Product => ({
  id,
  rev: 1,
  archivedAt: null,
  categoryId: null,
  name: `สินค้า ${id}`,
  sku: null,
  priceSatang: 1000,
  sellBy: 'piece',
  unitName: 'ชิ้น',
  taxCategory: 'vat',
  trackStock: true,
  lowStockMilli: null,
  isAvailable: true,
  imageKey: null,
  sortOrder: 0,
  ...change,
});
const water = product('water', { lowStockMilli: 5000 });
const coffee = product('coffee');
const service = product('service', { trackStock: false, lowStockMilli: 5000 });
const products = [water, coffee, service];
const byId = new Map(products.map((item) => [item.id, item]));
const stock = (onHand: Record<string, number>, asOf: string | null = '2026-12-25T00:00:00Z') =>
  ({ asOf, onHand: new Map(Object.entries(onHand)), unsent: [] }) satisfies LocalStock;
const large = [{ id: 'large', name: 'ใหญ่', priceSatang: 1000 }];

it('ใกล้หมดเฉพาะสินค้าที่ตั้งจำนวนเตือนและรู้ยอด', () => {
  expect([...lowOnHand(products, stock({ water: 5000 }))]).toEqual([['water', 5000]]);
  // ไม่มีในยอดที่ได้มาคือ 0
  expect([...lowOnHand(products, stock({}))]).toEqual([['water', 0]]);
  expect(lowOnHand(products, stock({ water: 5001 })).size).toBe(0);
  expect(lowOnHand(products, stock({}, null)).size).toBe(0);
});

it('ขายเกินคิดจากทุกแถวของสินค้านั้นรวมกัน ใส่เท่าที่เหลือพอดีไม่เตือน', () => {
  const two = addToCart(addToCart([], coffee, 1000), coffee, 1000, large);
  expect(two).toHaveLength(2);
  expect(oversoldOnHand(two, byId, stock({ coffee: 2000 })).size).toBe(0);
  expect([...oversoldOnHand(two, byId, stock({ coffee: 1000 }))]).toEqual([['coffee', 1000]]);
  expect([...oversoldOnHand(two, byId, stock({ coffee: -3000 }))]).toEqual([['coffee', -3000]]);
});

it('ไม่รู้ยอด ไม่ตัดสต๊อก หรือไม่มีสินค้านั้นในร้านแล้ว ไม่เตือนขายเกิน', () => {
  const gone = product('gone');
  const lines = addToCart(addToCart([], service, 1000), gone, 1000);
  expect(oversoldOnHand(lines, byId, stock({})).size).toBe(0);
  expect(oversoldOnHand(addToCart([], water, 1000), byId, stock({}, null)).size).toBe(0);
});

it('ข้อความบอกจำนวนที่เหลือ และไม่บอกเลขติดลบ', () => {
  expect([1_200_500, 0, -2000].map(oversoldText)).toEqual([
    'เหลือในสต๊อก 1,200.5 แต่ขายต่อได้',
    'ในสต๊อกไม่เหลือแล้ว แต่ขายต่อได้',
    'ในสต๊อกไม่เหลือแล้ว แต่ขายต่อได้',
  ]);
});
