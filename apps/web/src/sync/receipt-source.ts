import { orderCreateSchema, type ReceiptSource } from '@pos/core';
import type { DeviceDatabase } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';

/** ข้อมูลบนใบเสร็จของบิลที่ปิดแล้ว ใช้ได้ตอนไม่มีเน็ต ไม่มีแถวผู้เสียภาษีที่เอกสารอ้างให้หยุด ไม่ใช้แถวอื่นแทน */
export function readReceiptSource(database: DeviceDatabase, opId: string): Promise<ReceiptSource> {
  const { state, operations, shops, taxProfiles, registers, staff } = database;
  return withLocalErrors(() =>
    database.transaction(
      'r',
      [state, operations, shops, taxProfiles, registers, staff],
      async () => {
        const { registerId } = await database.requireDevice();
        const operation = await operations.get({ opId });
        const order = orderCreateSchema.safeParse(operation?.payload);
        const shop = await shops.toCollection().first();
        if (!order.success || !operation?.document || !shop) throw new LocalError('invalid_data');
        const taxProfile = await taxProfiles.get(order.data.document.taxProfileId);
        if (!taxProfile) throw new LocalError('invalid_data');
        return {
          order: order.data,
          document: operation.document,
          shopName: shop.name,
          timeZone: shop.timezone,
          taxProfile,
          registerCode: (await registers.get(registerId))?.code ?? null,
          staffName: (await staff.get(order.data.staffId))?.name ?? null,
          isPractice: database.isPractice,
        };
      },
    ),
  );
}
