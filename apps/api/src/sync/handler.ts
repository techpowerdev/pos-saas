import type { SyncErrorCode } from '@pos/core';
import type { z } from 'zod';
import type { ShopTransaction } from '../platform/index.ts';

/** งานที่ตรวจไม่ผ่าน `detail` บอกตำแหน่งที่ผิด ห้ามใส่เนื้อหาบิล */
export class Rejected extends Error {
  override readonly name = 'Rejected';
  readonly code: SyncErrorCode;
  readonly detail: string | null;

  constructor(code: SyncErrorCode, detail: string | null = null) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

/** มาจากตัวตนของเครื่องเสมอ ไม่ใช่จากเนื้อหางาน */
export type Sender = { shopId: string; deviceId: string; registerId: string };

export type ReceivedOperation<Payload = unknown> = {
  opId: string;
  seq: number;
  type: string;
  entityId: string;
  occurredAt: string;
  payload: Payload;
  payloadHash: string;
  /** เรื่องที่เจ้าของตัดสินใจรับแล้ว ตัวรับจึงไม่ต้องตรวจ */
  waived: readonly SyncErrorCode[];
  /** เจ้าของที่สั่งตรวจงานที่ถูกกักนี้ `null` คืองานที่เพิ่งส่งมา */
  reviewedBy: string | null;
};

/**
 * ตัวรับของงานหนึ่งชนิด ทำงานใน transaction เดียวกับการจองรหัสงาน
 * ถ้าไม่รับให้ throw `Rejected` สิ่งที่บันทึกไปแล้วจะถูกย้อนและงานถูกกัก
 */
export type OperationHandler = (
  tx: ShopTransaction,
  sender: Sender,
  operation: ReceivedOperation,
) => Promise<void>;

const MAX_DETAIL_LENGTH = 500;

export function defineHandler<Payload>(
  schema: z.ZodType<Payload>,
  apply: (
    tx: ShopTransaction,
    sender: Sender,
    operation: ReceivedOperation<Payload>,
  ) => Promise<void>,
): OperationHandler {
  return async (tx, sender, operation) => {
    const parsed = schema.safeParse(operation.payload);
    if (!parsed.success) {
      const problems = parsed.error.issues.map(({ path, code }) => `${path.join('.')}: ${code}`);
      throw new Rejected('invalid_payload', problems.join(', ').slice(0, MAX_DETAIL_LENGTH));
    }
    await apply(tx, sender, { ...operation, payload: parsed.data });
  };
}
