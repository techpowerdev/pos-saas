import { z } from 'zod';
import { SERVICE_CHARGE_CHOICES_BP } from '../restaurant/index.ts';

/** ร้านนั่งโต๊ะยังไม่เปิดให้สมัคร */
export const BUSINESS_TYPES = ['cafe', 'retail', 'service', 'other'] as const;

/** เพดานส่วนลดของคนขายที่เจ้าของเลือกได้ หน่วย 1/10000 */
export const DISCOUNT_CAP_CHOICES_BP = [0, 500, 1000, 2000] as const;
/** ร้านที่ยังไม่เคยตั้ง และเครื่องที่เก็บข้อมูลไว้ก่อนมีเพดาน */
export const DEFAULT_DISCOUNT_CAP_BP = 1000;

/**
 * รับทุกค่าที่ใช้ได้จริง เพราะรุ่นถัดไปอาจมีตัวเลือกเพิ่ม
 * ถ้าไม่มีหรือใช้ไม่ได้ให้ใช้ค่าเริ่มต้น เครื่องต้องขายได้และเจ้าของต้องเข้ามาแก้ได้
 */
export const discountCapSchema = z.number().int().min(0).max(10_000).catch(DEFAULT_DISCOUNT_CAP_BP);

export const shopDiscountSchema = z.object({ discountCapBp: discountCapSchema });
export const shopSettingsSchema = shopDiscountSchema.extend({
  /** รับทุกค่าที่ฐานข้อมูลมี เพราะรุ่นถัดไปอาจมีประเภทเพิ่ม */
  businessType: z.string(),
  /** `null` คือยังไม่เคยตั้ง ใช้ตามประเภทร้าน ดู `usesQueue` */
  usesQueue: z.boolean().nullable(),
  /** ร้านเปิดโต๊ะและคิดเงินทีหลังได้ */
  usesTables: z.boolean(),
  /** ค่าบริการของบิลโต๊ะ หน่วย 1/10000 ค่า 0 คือไม่คิด */
  serviceChargeBp: z.int().min(0),
});
/** ส่งเฉพาะช่องที่เปลี่ยน ช่องที่ไม่ส่งคงเดิม */
export const updateShopSettingsSchema = z
  .strictObject({
    discountCapBp: z.literal(DISCOUNT_CAP_CHOICES_BP, 'เลือกเพดานจากตัวเลือกที่มี'),
    businessType: z.enum(BUSINESS_TYPES, 'เลือกประเภทร้านจากตัวเลือกที่มี'),
    usesQueue: z.boolean(),
    usesTables: z.boolean(),
    serviceChargeBp: z.literal(SERVICE_CHARGE_CHOICES_BP, 'เลือกค่าบริการจากตัวเลือกที่มี'),
  })
  .partial()
  .refine((change) => Object.keys(change).length > 0, 'ไม่มีอะไรให้แก้');

/** ร้านตั้งอะไรไปแล้วบ้าง ใช้ในหน้าเริ่มต้นของร้านใหม่ */
export const shopSetupSchema = z.object({
  businessType: z.string(),
  productCount: z.int().nonnegative(),
  hasDevice: z.boolean(),
  hasPromptpay: z.boolean(),
  /** มีเลขผู้เสียภาษีให้แสดงบนใบเสร็จ */
  hasTaxId: z.boolean(),
  /** รวมเจ้าของ */
  staffCount: z.int().nonnegative(),
  /** เซิร์ฟเวอร์มีบิลของร้านนี้แล้ว */
  hasSold: z.boolean(),
});

export type ShopSettings = z.infer<typeof shopSettingsSchema>;
export type ShopSetup = z.infer<typeof shopSetupSchema>;
export type UpdateShopSettings = z.infer<typeof updateShopSettingsSchema>;
