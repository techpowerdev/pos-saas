import type { DocType, RefundedBill } from '@pos/core';
import type { DeviceDatabase, IssuedDocument, NewOperation, Operation } from './database.ts';
import { LocalError, withLocalErrors } from './local-error.ts';
import { addOperations } from './operations.ts';

/** เอกสารที่แอปรุ่นนี้ออกมีชื่อร้านเสมอ (ADR C7-01) */
export type NamedDocument = { document: { shopName: string } };

type DocumentRequest = {
  /** รหัสของงานแรกที่ `build` คืน กำหนดครั้งเดียวตอนกดปิดบิล แล้วใช้รหัสเดิมเมื่อสั่งซ้ำ */
  opId: string;
  docType: DocType;
  /** ประกอบงานจากเลขที่ได้ ข้อมูลอื่นรวมถึงเวลาต้องเหมือนเดิมเมื่อสั่งซ้ำ ไม่งั้นได้ `operation_conflict` */
  build: (document: IssuedDocument) => readonly [NewOperation, ...NewOperation[]];
  /** เก็บคู่กับงานในเครื่องเมื่อเอกสารเป็นใบคืนเงิน */
  refundedBill?: RefundedBill;
  /** เขียน `state` ส่วนอื่นพร้อมกัน เช่น ล้างบิลที่ทำอยู่ ไม่เรียกเมื่อสั่งซ้ำ เพราะตอนนั้นอาจเป็นบิลใหม่แล้ว */
  alsoWrite?: (database: DeviceDatabase) => Promise<void>;
};

async function nextDocument(database: DeviceDatabase, docType: DocType): Promise<IssuedDocument> {
  const context = await database.readState('context');
  const series = context?.docSeries.find((item) => item.docType === docType);
  if (!series) throw new LocalError('no_doc_series');
  const numbers = (await database.readState('docNumbers')) ?? {};
  const docNo = (numbers[series.id] ?? 0) + 1;
  await database.writeState('docNumbers', { ...numbers, [series.id]: docNo });
  return { seriesId: series.id, docType, prefix: series.prefix, docNo };
}

/**
 * ออกเลขเอกสารและบันทึกงานในครั้งเดียว ได้ครบหรือไม่ได้เลย เลขจึงไม่ข้ามและไม่ซ้ำ (ADR A5-01)
 * พิมพ์หรือบอกว่าปิดบิลแล้วได้หลังฟังก์ชันนี้สำเร็จเท่านั้น ถ้าไม่แน่ใจให้เรียกซ้ำด้วย `opId` เดิม
 */
export function recordWithDocument(
  database: DeviceDatabase,
  { opId, docType, build, refundedBill, alsoWrite }: DocumentRequest,
): Promise<{ document: IssuedDocument; operations: Operation[] }> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, database.operations, async () => {
      await database.requireSaleTab();
      const existing = await database.operations.get({ opId });
      if (existing && existing.document?.docType !== docType) {
        throw new LocalError('operation_conflict');
      }
      const document = existing?.document ?? (await nextDocument(database, docType));
      const input = build(document);
      if (input[0].opId !== opId) throw new LocalError('operation_conflict');
      const lastSeq = await database.readState('lastSeq');
      const operations = await addOperations(database, input, {
        document,
        ...(refundedBill && { refundedBill }),
      });
      if (!existing) await alsoWrite?.(database);
      // สั่งซ้ำแล้วมีงานเพิ่ม แปลว่าผู้เรียกสร้างรหัสงานใหม่ ถ้าปล่อยไว้งานพ่วงจะถูกบันทึกสองครั้ง
      else if ((await database.readState('lastSeq')) !== lastSeq) {
        throw new LocalError('operation_conflict');
      }
      return { document, operations };
    }),
  );
}
