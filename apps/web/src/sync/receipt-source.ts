import {
  type DocumentHeader,
  orderCreateSchema,
  type ReceiptSource,
  type RefundSlipSource,
  refundCreateSchema,
} from '@pos/core';
import type { DeviceDatabase, Operation } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { nameOf } from './shift.ts';

type HeaderRequest = {
  operation: Operation | undefined;
  document: { taxProfileId: string; shopName?: string | undefined };
  staffId: string;
};

/** ไม่มีแถวผู้เสียภาษีที่เอกสารอ้างให้หยุด ไม่ใช้แถวอื่นแทน */
async function readHeader(
  database: DeviceDatabase,
  { operation, document, staffId }: HeaderRequest,
): Promise<DocumentHeader> {
  const { registerId } = await database.requireDevice();
  const shop = await database.shops.toCollection().first();
  const taxProfile = await database.taxProfiles.get(document.taxProfileId);
  if (!operation?.document || !shop || !taxProfile) throw new LocalError('invalid_data');
  return {
    document: operation.document,
    shopName: document.shopName ?? (await database.readState('firstShopName')) ?? shop.name,
    timeZone: shop.timezone,
    taxProfile,
    registerCode: (await database.registers.get(registerId))?.code ?? null,
    staffName: await nameOf(database, staffId),
  };
}

function readDocument<T>(
  database: DeviceDatabase,
  opId: string,
  describe: (operation: Operation | undefined) => Promise<T>,
): Promise<T> {
  const { state, operations, shops, taxProfiles, registers, staff } = database;
  const tables = [state, operations, shops, taxProfiles, registers, staff];
  return withLocalErrors(() =>
    database.transaction('r', tables, async () => describe(await operations.get({ opId }))),
  );
}

/** ข้อมูลบนใบเสร็จของบิลที่ปิดแล้ว ใช้ได้ตอนไม่มีเน็ต */
export const readReceiptSource = (database: DeviceDatabase, opId: string): Promise<ReceiptSource> =>
  readDocument(database, opId, async (operation) => {
    const order = orderCreateSchema.safeParse(operation?.payload).data;
    if (!order) throw new LocalError('invalid_data');
    const { staffId, document } = order;
    const header = await readHeader(database, { operation, document, staffId });
    return { ...header, order, isPractice: database.isPractice };
  });

/** ข้อมูลบนใบคืนเงิน ใช้ได้แม้บิลเดิมถูกล้างจากเครื่องแล้ว */
export const readRefundSlipSource = (
  database: DeviceDatabase,
  opId: string,
): Promise<RefundSlipSource> =>
  readDocument(database, opId, async (operation) => {
    const refund = refundCreateSchema.safeParse(operation?.payload).data;
    if (!refund || !operation?.refundedBill) throw new LocalError('invalid_data');
    const { staffId, document } = refund;
    return {
      ...(await readHeader(database, { operation, document, staffId })),
      refund,
      bill: operation.refundedBill,
      approverName: await nameOf(database, refund.approvedBy),
    };
  });
