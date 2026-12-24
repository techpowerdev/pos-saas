import type { CatalogModifierGroup, CatalogProduct, ModifierGroupValues } from '@pos/core';
import { type CatalogClient, codeOf } from './connection.ts';
import { changesFrom, differentFields, type FormValues, valuesOf } from './draft.ts';
import { groupValuesOf, isSameGroup } from './modifier-draft.ts';

export type SaveResult<Saved> = { status: 'saved' | 'conflict'; saved: Saved };

type SaveInput<Saved, Values> = {
  id: string;
  /** ค่าที่เห็นตอนเริ่มแก้ `null` คือของใหม่ */
  base: Saved | null;
  values: Values;
  /** ค่าที่เคยส่งจากหน้านี้แล้วไม่รู้ผล เพราะคำตอบไม่กลับมา */
  unconfirmed: readonly Values[];
};
type Server<Saved, Values> = {
  add: () => Promise<Saved>;
  edit: (current: Saved) => Promise<Saved>;
  latest: () => Promise<Saved>;
  /** รหัสข้อผิดพลาดเมื่อมีคนแก้ก่อน */
  changedCode: string;
  valuesOf: (saved: Saved) => Values;
  isSame: (a: Values, b: Values) => boolean;
};

const MAX_ATTEMPTS = 3;

/**
 * บันทึกโดยไม่ทับงานของคนอื่น คืน `conflict` พร้อมค่าล่าสุดเมื่อต้องให้ผู้ใช้ตัดสิน
 * คำสั่งที่เคยสำเร็จแต่คำตอบหายไม่นับว่าเป็นคนอื่นแก้
 */
async function save<Saved, Values>(
  { base, values, unconfirmed }: SaveInput<Saved, Values>,
  server: Server<Saved, Values>,
): Promise<SaveResult<Saved>> {
  const isSame = (saved: Saved, other: Values) => server.isSame(server.valuesOf(saved), other);
  const isMine = (saved: Saved) => unconfirmed.some((sent) => isSame(saved, sent));

  let current = base;
  if (!current) {
    // ส่งรหัสเดิมซ้ำจะได้ของที่บันทึกไปแล้วกลับมา ซึ่งอาจเป็นค่าก่อนแก้ครั้งล่าสุด
    current = await server.add();
    if (!isSame(current, values) && !isMine(current)) return { status: 'conflict', saved: current };
  }
  for (let attempt = 1; ; attempt += 1) {
    if (isSame(current, values)) return { status: 'saved', saved: current };
    try {
      return { status: 'saved', saved: await server.edit(current) };
    } catch (error) {
      if (codeOf(error) !== server.changedCode) throw error;
      const latest = await server.latest();
      if (isSame(latest, values)) return { status: 'saved', saved: latest };
      // อีกคนแก้แค่ช่องที่ไม่อยู่ในหน้านี้ เช่น ตั้งว่าหมด
      // แต่ถ้าเคยส่งแล้วไม่รู้ผล ค่าที่เท่าเดิมอาจเป็นอีกคนที่แก้กลับ จึงต้องถาม
      const isUntouched = unconfirmed.length === 0 && isSame(latest, server.valuesOf(current));
      const canContinue = isMine(latest) || isUntouched;
      if (!canContinue || attempt === MAX_ATTEMPTS) return { status: 'conflict', saved: latest };
      current = latest;
    }
  }
}

export const saveProduct = (client: CatalogClient, input: SaveInput<CatalogProduct, FormValues>) =>
  save(input, {
    add: () => client.addProduct({ id: input.id, ...input.values }),
    edit: (current) => client.editProduct(current, changesFrom(valuesOf(current), input.values)),
    latest: () => client.product(input.id),
    changedCode: 'product_changed',
    valuesOf,
    isSame: (a, b) => differentFields(a, b).length === 0,
  });

export const saveModifierGroup = (
  client: CatalogClient,
  input: SaveInput<CatalogModifierGroup, ModifierGroupValues>,
) =>
  save(input, {
    add: () => client.addModifierGroup({ id: input.id, ...input.values }),
    edit: (current) => client.editModifierGroup(current, input.values),
    latest: () => client.modifierGroup(input.id),
    changedCode: 'modifier_group_changed',
    valuesOf: groupValuesOf,
    isSame: isSameGroup,
  });
