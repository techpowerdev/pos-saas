import { z } from 'zod';

/** เพดานส่วนลดของคนขายที่เจ้าของเลือกได้ หน่วย 1/10000 */
export const DISCOUNT_CAP_CHOICES_BP = [0, 500, 1000, 2000] as const;
/** ร้านที่ยังไม่เคยตั้ง และเครื่องที่เก็บข้อมูลไว้ก่อนมีเพดาน */
export const DEFAULT_DISCOUNT_CAP_BP = 1000;

/**
 * รับทุกค่าที่ใช้ได้จริง เพราะรุ่นถัดไปอาจมีตัวเลือกเพิ่ม
 * ถ้าไม่มีหรือใช้ไม่ได้ให้ใช้ค่าเริ่มต้น เครื่องต้องขายได้และเจ้าของต้องเข้ามาแก้ได้
 */
export const discountCapSchema = z.number().int().min(0).max(10_000).catch(DEFAULT_DISCOUNT_CAP_BP);

export const shopSettingsSchema = z.object({ discountCapBp: discountCapSchema });
export const updateShopSettingsSchema = z.strictObject({
  discountCapBp: z.literal(DISCOUNT_CAP_CHOICES_BP, 'เลือกเพดานจากตัวเลือกที่มี'),
});

export type ShopSettings = z.infer<typeof shopSettingsSchema>;
export type UpdateShopSettings = z.infer<typeof updateShopSettingsSchema>;
