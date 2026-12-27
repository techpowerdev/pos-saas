import {
  type DiningTable,
  diningTableListSchema,
  diningTableSchema,
  type NewDiningTable,
  shopSettingsSchema,
} from '@pos/core';
import type { OwnerConnection } from '../sync/index.ts';

type Revised = Pick<DiningTable, 'id' | 'rev'>;
export type TableValues = Pick<DiningTable, 'name' | 'zone'>;

/** รหัสข้อผิดพลาดจากเซิร์ฟเวอร์ */
export function codeOf(error: unknown): string | null {
  const code = error instanceof Error && 'code' in error ? error.code : null;
  return typeof code === 'string' ? code : null;
}

export function createTablesClient({ request }: Pick<OwnerConnection, 'request'>) {
  const path = '/v1/tables';
  return {
    settings: () => request(shopSettingsSchema, 'GET', '/v1/shop/settings'),
    setUsesTables: (usesTables: boolean) =>
      request(shopSettingsSchema, 'PATCH', '/v1/shop/settings', { usesTables }),
    setServiceCharge: (serviceChargeBp: number) =>
      request(shopSettingsSchema, 'PATCH', '/v1/shop/settings', { serviceChargeBp }),
    list: async () => (await request(diningTableListSchema, 'GET', path)).tables,
    add: async (tables: NewDiningTable[]) =>
      (await request(diningTableListSchema, 'POST', path, { tables })).tables,
    edit: ({ id, rev }: Revised, values: TableValues) =>
      request(diningTableSchema, 'PATCH', `${path}/${id}`, { rev, ...values }),
    archive: ({ id, rev }: Revised) =>
      request(diningTableSchema, 'PATCH', `${path}/${id}`, { rev, archived: true }),
    order: async (ids: string[]) =>
      (await request(diningTableListSchema, 'PUT', `${path}/order`, { ids })).tables,
  };
}
