import type { ShopTransaction } from '../platform/index.ts';

type AuditEntry = {
  shopId: string;
  staffId: string | null;
  deviceId?: string | undefined;
  action: string;
  entity: string;
  entityId: string;
  before?: object;
  after?: object;
};

/** บันทึกใน transaction เดียวกับสิ่งที่เปลี่ยน ห้ามใส่ PIN หรือ hash ของ PIN */
export async function audit(tx: ShopTransaction, entry: AuditEntry): Promise<void> {
  await tx.query(
    `INSERT INTO pos.audit_logs
       (shop_id, id, actor_staff_id, device_id, action, entity, entity_id, before, after, occurred_at)
     VALUES ($1, uuidv7(), $2, $3, $4, $5, $6, $7, $8, now())`,
    [
      entry.shopId,
      entry.staffId,
      entry.deviceId ?? null,
      entry.action,
      entry.entity,
      entry.entityId,
      entry.before ?? null,
      entry.after ?? null,
    ],
  );
}
