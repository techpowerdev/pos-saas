import type { CatalogProduct } from '@pos/core';
import { type CatalogClient, codeOf } from './connection.ts';
import { changesFrom, differentFields, type FormValues, valuesOf } from './draft.ts';

type SaveInput = {
  id: string;
  /** สินค้าที่เห็นตอนเริ่มแก้ `null` คือสินค้าใหม่ */
  base: CatalogProduct | null;
  values: FormValues;
  /** ค่าที่เคยส่งจากหน้านี้แล้วไม่รู้ผล เพราะคำตอบไม่กลับมา */
  unconfirmed: readonly FormValues[];
};

export type SaveResult = { status: 'saved' | 'conflict'; product: CatalogProduct };

const MAX_ATTEMPTS = 3;

/**
 * บันทึกโดยไม่ทับงานของคนอื่น คืน `conflict` พร้อมค่าล่าสุดเมื่อต้องให้ผู้ใช้ตัดสิน
 * คำสั่งที่เคยสำเร็จแต่คำตอบหายไม่นับว่าเป็นคนอื่นแก้
 */
export async function saveProduct(
  client: CatalogClient,
  { id, base, values, unconfirmed }: SaveInput,
): Promise<SaveResult> {
  const isSame = (product: CatalogProduct, other: FormValues) =>
    differentFields(valuesOf(product), other).length === 0;
  const isMine = (product: CatalogProduct) => unconfirmed.some((sent) => isSame(product, sent));

  let current = base;
  if (!current) {
    // ส่งรหัสเดิมซ้ำจะได้สินค้าที่บันทึกไปแล้วกลับมา ซึ่งอาจเป็นค่าก่อนแก้ครั้งล่าสุด
    current = await client.addProduct({ id, ...values });
    if (!isSame(current, values) && !isMine(current)) {
      return { status: 'conflict', product: current };
    }
  }
  for (let attempt = 1; ; attempt += 1) {
    const change = changesFrom(valuesOf(current), values);
    if (Object.keys(change).length === 0) return { status: 'saved', product: current };
    try {
      return { status: 'saved', product: await client.editProduct(current, change) };
    } catch (error) {
      if (codeOf(error) !== 'product_changed') throw error;
      const latest = await client.product(id);
      if (isSame(latest, values)) return { status: 'saved', product: latest };
      // อีกคนแค่ตั้งว่าหมด ไม่ได้แตะช่องในหน้านี้
      // แต่ถ้าเคยส่งแล้วไม่รู้ผล ค่าที่เท่าเดิมอาจเป็นอีกคนที่แก้กลับ จึงต้องถาม
      const isUntouched = unconfirmed.length === 0 && isSame(latest, valuesOf(current));
      const canContinue = isMine(latest) || isUntouched;
      if (!canContinue || attempt === MAX_ATTEMPTS) return { status: 'conflict', product: latest };
      current = latest;
    }
  }
}
