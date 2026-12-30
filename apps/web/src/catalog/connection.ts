import {
  type CatalogProduct,
  type CreateStockMovement,
  catalogSchema,
  categoryListSchema,
  categorySchema,
  importResultSchema,
  type ModifierGroupValues,
  modifierGroupSchema,
  type ProductImport,
  productSchema,
  shopSettingsSchema,
  stockHistorySchema,
  stockResultSchema,
} from '@pos/core';
import type { FormValues } from './draft.ts';

type Schema<T> = { parse(value: unknown): T };

/** ทางไปเซิร์ฟเวอร์ กลุ่ม account เป็นคนส่งมาให้ เพราะรู้เรื่องสิทธิ์และ PIN ที่หมดอายุ */
export type Connection = {
  request: <T>(schema: Schema<T>, method: string, url: string, body?: object) => Promise<T>;
  /** ข้อความภาษาไทยของข้อผิดพลาดใด ๆ */
  messageOf: (error: unknown) => string;
};

/** รหัสข้อผิดพลาดจากเซิร์ฟเวอร์ `offline` คือไปไม่ถึงเซิร์ฟเวอร์ */
export function codeOf(error: unknown): string | null {
  const code = error instanceof Error && 'code' in error ? error.code : null;
  return typeof code === 'string' ? code : null;
}

export type ProductChange = Partial<FormValues & Pick<CatalogProduct, 'isAvailable'>>;
type Revised = { id: string; rev: number };

export function createClient({ request }: Pick<Connection, 'request'>) {
  const product = (id: string) => `/v1/products/${id}`;
  const category = (id: string) => `/v1/categories/${id}`;
  const modifierGroup = (id: string) => `/v1/modifier-groups/${id}`;
  return {
    catalog: () => request(catalogSchema, 'GET', '/v1/catalog'),
    product: (id: string) => request(productSchema, 'GET', product(id)),
    stockHistory: (id: string) =>
      request(stockHistorySchema, 'GET', `${product(id)}/stock-movements`),
    shopSettings: () => request(shopSettingsSchema, 'GET', '/v1/shop/settings'),
    moveStock: (movement: CreateStockMovement) =>
      request(stockResultSchema, 'POST', '/v1/stock-movements', movement),
    addProduct: (values: FormValues & { id: string }) =>
      request(productSchema, 'POST', '/v1/products', values),
    editProduct: ({ id, rev }: Revised, change: ProductChange) =>
      request(productSchema, 'PATCH', product(id), { rev, ...change }),
    importProducts: (batch: ProductImport) =>
      request(importResultSchema, 'POST', '/v1/product-imports', batch),
    archiveProduct: ({ id, rev }: Revised) =>
      request(productSchema, 'PATCH', product(id), { rev, archived: true }),
    addCategory: (id: string, name: string) =>
      request(categorySchema, 'POST', '/v1/categories', { id, name }),
    renameCategory: ({ id, rev }: Revised, name: string) =>
      request(categorySchema, 'PATCH', category(id), { rev, name }),
    archiveCategory: ({ id, rev }: Revised) =>
      request(categorySchema, 'PATCH', category(id), { rev, archived: true }),
    orderCategories: (ids: string[]) =>
      request(categoryListSchema, 'PUT', '/v1/categories/order', { ids }),
    modifierGroup: (id: string) => request(modifierGroupSchema, 'GET', modifierGroup(id)),
    addModifierGroup: (values: ModifierGroupValues & { id: string }) =>
      request(modifierGroupSchema, 'POST', '/v1/modifier-groups', values),
    editModifierGroup: ({ id, rev }: Revised, values: ModifierGroupValues) =>
      request(modifierGroupSchema, 'PATCH', modifierGroup(id), { rev, ...values }),
    archiveModifierGroup: ({ id, rev }: Revised, affectedProducts: number) =>
      request(modifierGroupSchema, 'PATCH', modifierGroup(id), {
        rev,
        archived: true,
        affectedProducts,
      }),
  };
}

export type CatalogClient = ReturnType<typeof createClient>;
