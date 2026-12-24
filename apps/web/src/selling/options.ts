import type { CartModifier } from '../sync/index.ts';
import type { ModifierGroup } from './catalog.ts';

type Groups = readonly ModifierGroup[];
/** รหัสตัวเลือกที่เลือกอยู่ */
export type Picked = ReadonlySet<string>;

/** ค่าตั้งต้นที่หมดไม่ถูกแทนด้วยตัวอื่น เพราะอาจคิดเงินผิดขนาดโดยไม่มีใครเห็น */
export const defaultPicks = (groups: Groups): Picked =>
  new Set(
    groups.flatMap(({ modifiers }) =>
      modifiers.filter((item) => item.isDefault && item.isAvailable).map((item) => item.id),
    ),
  );

const countPicked = ({ modifiers }: ModifierGroup, picked: Picked) =>
  modifiers.filter((item) => picked.has(item.id)).length;

/** แตะตัวเลือกหนึ่งครั้ง กลุ่มที่เลือกได้อย่างเดียวจะเปลี่ยนไปเป็นตัวใหม่ */
export function togglePick(group: ModifierGroup, picked: Picked, id: string): Picked {
  const next = new Set(picked);
  const isRequiredChoice = group.minSelect > 0 && group.maxSelect === 1;
  if (picked.has(id)) {
    if (!isRequiredChoice) next.delete(id);
    return next;
  }
  if (group.maxSelect === 1) for (const item of group.modifiers) next.delete(item.id);
  else if (countPicked(group, picked) >= group.maxSelect) return picked;
  return next.add(id);
}

/** กลุ่มที่ยังเลือกไม่ครบ */
export const missingGroups = (groups: Groups, picked: Picked): ModifierGroup[] =>
  groups.filter((group) => countPicked(group, picked) < group.minSelect);

/** กลุ่มที่ต้องเลือกแต่เหลือไม่พอให้เลือก จึงขายเมนูนี้ไม่ได้ */
export const soldOutGroups = (groups: Groups): ModifierGroup[] =>
  groups.filter(
    ({ minSelect, modifiers }) => modifiers.filter((item) => item.isAvailable).length < minSelect,
  );

/** เรียงตามที่แสดง การแตะคนละลำดับจึงได้รายการเดียวกัน */
export const pickedModifiers = (groups: Groups, picked: Picked): CartModifier[] =>
  groups.flatMap(({ modifiers }) =>
    modifiers
      .filter((item) => picked.has(item.id))
      .map(({ id, name, priceSatang }) => ({ id, name, priceSatang })),
  );
