import type { DeviceDatabase, NewOperation, Operation } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';

/** ข้อความเดียวกันเสมอสำหรับเนื้อหาเดียวกัน ไม่ขึ้นกับลำดับของช่อง */
function canonical({ type, entityId, occurredAt, payload }: NewOperation): string {
  return JSON.stringify([type, entityId, occurredAt, payload], (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

/**
 * บันทึกงานหน้าร้านทั้งชุดในครั้งเดียว ได้ครบหรือไม่ได้เลย
 * แสดงว่าปิดบิลแล้ว พิมพ์ หรือส่งได้หลังฟังก์ชันนี้สำเร็จเท่านั้น
 * ถ้าไม่แน่ใจว่าสำเร็จ ให้เรียกซ้ำด้วย `opId` เดิม
 */
export function recordOperations(
  database: DeviceDatabase,
  input: readonly NewOperation[],
): Promise<Operation[]> {
  return withLocalErrors(async () => {
    // คัดลอกก่อน เพื่อไม่ให้การแก้ตะกร้าระหว่างรอเปลี่ยนเนื้อหาที่บันทึก
    const operations = structuredClone(input);
    return database.transaction('rw', database.state, database.operations, async () => {
      await database.requireActiveDevice();
      return addOperations(database, operations);
    });
  });
}

/** เรียกใน transaction ที่ตรวจเครื่องแล้ว งานที่เคยบันทึกได้ฉบับเดิม */
export async function addOperations(
  database: DeviceDatabase,
  operations: readonly NewOperation[],
  /** เก็บคู่กับงานใหม่ในเครื่อง ไม่ส่งขึ้นเซิร์ฟเวอร์ */
  kept: Pick<Operation, 'document' | 'refundedBill'> = {},
): Promise<Operation[]> {
  let seq = (await database.readState('lastSeq')) ?? 0;
  const saved: Operation[] = [];
  for (const { opId, type, entityId, occurredAt, payload } of operations) {
    const operation = { opId, type, entityId, occurredAt, payload };
    const existing = await database.operations.get({ opId });
    if (existing) {
      if (canonical(existing) !== canonical(operation)) {
        throw new LocalError('operation_conflict');
      }
      saved.push(existing);
      continue;
    }
    seq += 1;
    const added = { ...operation, ...kept, seq, pendingSeq: seq };
    await database.operations.add(added);
    saved.push(added);
  }
  await database.writeState('lastSeq', seq);
  return saved;
}

/** งานที่ยังไม่ส่ง เรียงจากเก่าสุด อ่านจากฐานของเครื่องที่เลิกใช้แล้วได้ด้วย */
export function readPending(database: DeviceDatabase, limit: number): Promise<Operation[]> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      return database.operations.orderBy('pendingSeq').limit(limit).toArray();
    }),
  );
}

export function countPending(database: DeviceDatabase): Promise<number> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.operations, async () => {
      await database.requireDevice();
      return database.operations.orderBy('pendingSeq').count();
    }),
  );
}

/** งานที่ยังต้องส่งซ้ำเพราะเซิร์ฟเวอร์ทำหาย เรียกใน transaction ที่อ่านงานได้ */
export async function resendLeft(database: DeviceDatabase): Promise<number> {
  const until = await database.readState('resendUntil');
  if (until === undefined) return 0;
  return database.operations.where('pendingSeq').belowOrEqual(until).count();
}

/** ใช้เมื่อยังไม่ได้จดงานล่าสุดไว้ ลำดับสูงสุดหาได้โดยไม่ต้องอ่านทุกงาน และถูกแทนด้วยงานจริงหลังส่งครั้งถัดไป */
export const newestSent = async (database: DeviceDatabase): Promise<string | undefined> => {
  const isSent = ({ sentAt }: Operation) => sentAt !== undefined;
  return (await database.operations.orderBy('seq').reverse().filter(isSent).first())?.opId;
};

/** งานล่าสุดที่เซิร์ฟเวอร์ตอบรับ ใช้ถามว่าเซิร์ฟเวอร์ทำงานหายไหม เรียกใน transaction ที่อ่านงานได้ */
export const readLastSaved = async (database: DeviceDatabase): Promise<string | undefined> =>
  (await database.readState('lastSavedOpId')) ?? newestSent(database);
