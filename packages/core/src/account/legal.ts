import { z } from 'zod';
import { addDays } from './membership.ts';

const MAX_TEXT_LENGTH = 60_000;
/** ช่องที่ยังไม่ได้เติม หรือคำที่ติดมาจากร่าง */
const UNFINISHED = /[【】]|ฉบับร่าง/;

const text = z
  .string()
  .transform((value) => value.replace(/\r\n?/g, '\n').trim())
  .pipe(
    z
      .string()
      .min(1, 'กรุณาใส่ข้อความ')
      .max(MAX_TEXT_LENGTH, 'ข้อความยาวเกินไป')
      .refine((value) => !UNFINISHED.test(value), 'ยังมีช่อง 【 】 หรือคำว่า “ฉบับร่าง” ค้างอยู่')
      // ฐานข้อมูลเก็บไม่ได้ หรือเก็บแล้วไม่เหมือนเดิม ลายนิ้วมือจึงตรวจซ้ำไม่ได้
      .refine((value) => !/\0|\p{Surrogate}/u.test(value), 'มีอักขระที่ใช้ไม่ได้'),
  );
const texts = { terms: text, dataProcessing: text, privacy: text };
const edition = z.number().int().positive();

/** เอกสารสามฉบับที่ประกาศพร้อมกันด้วยเลขเดียว */
export const legalEditionSchema = z.object({
  edition,
  effectiveOn: z.iso.date(),
  terms: z.string(),
  dataProcessing: z.string(),
  privacy: z.string(),
});

export const legalStatusSchema = z.object({
  /** ฉบับที่ใช้อยู่วันนี้ `null` คือยังไม่ประกาศ */
  current: legalEditionSchema.nullable(),
  signupOpen: z.boolean(),
});

export const shopLegalSchema = z.object({
  /** `null` คือร้านที่สมัครก่อนมีข้อตกลง */
  accepted: legalEditionSchema.extend({ acceptedAt: z.iso.datetime() }).nullable(),
});

export const operatorLegalSchema = z.object({
  /** ใหม่สุดก่อน */
  editions: z.array(
    z.object({
      edition,
      effectiveOn: z.iso.date(),
      publishedAt: z.iso.datetime(),
      publishedBy: z.string(),
      status: z.enum(['scheduled', 'current', 'replaced']),
    }),
  ),
  /** ข้อความของฉบับใหม่สุด ใช้เป็นจุดเริ่มของฉบับถัดไป */
  latest: legalEditionSchema.nullable(),
  /** วันนี้ตามเวลาไทย */
  today: z.iso.date(),
});

export const publishLegalSchema = z.strictObject({
  /** เลขฉบับใหม่สุดที่เห็นตอนเขียน 0 คือยังไม่มี ถ้ามีคนประกาศไปก่อนจะไม่ได้ฉบับซ้อน */
  lastEdition: z.number().int().min(0),
  effectiveOn: z.iso.date('เลือกวันที่'),
  ...texts,
});

/**
 * ข้อความบอกว่าวันเริ่มใช้ผิดอย่างไร `null` คือใช้ได้
 * ไม่ห้ามวันที่ก่อนฉบับที่รอเริ่มใช้ เพราะต้องประกาศแทนฉบับที่ตั้งวันผิดได้
 */
export function effectiveOnProblem(effectiveOn: string, today: string): string | null {
  if (effectiveOn < today) return 'เลือกวันนี้หรือหลังจากนี้';
  // ปี พ.ศ. ที่พิมพ์ในช่องปี ค.ศ. ต้องไม่ผ่าน
  if (effectiveOn > addDays(today, 365)) return 'ตั้งล่วงหน้าได้ไม่เกิน 1 ปี และช่องนี้ใช้ปี ค.ศ.';
  return null;
}

export type LegalEdition = z.infer<typeof legalEditionSchema>;
export type LegalStatus = z.infer<typeof legalStatusSchema>;
export type OperatorLegal = z.infer<typeof operatorLegalSchema>;
export type PublishLegal = z.infer<typeof publishLegalSchema>;
export type ShopLegal = z.infer<typeof shopLegalSchema>;
