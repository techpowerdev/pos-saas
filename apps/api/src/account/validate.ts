import { fromJsonNames } from '@pos/core';
import type { z } from 'zod';
import { AppError } from '../platform/index.ts';

/** ข้อความแรกที่เป็นภาษาไทยมาจาก schema ใน core ส่วนที่เหลือใช้ข้อความกลาง */
export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => issue.message)
    .find((text) => /[ก-๙]/.test(text));
  throw new AppError(400, 'bad_request', message ?? 'ข้อมูลที่ส่งมาไม่ถูกต้อง');
}

/** Fastify ให้ query เป็น object ชนิดพิเศษ ถ้าไม่คัดลอกก่อน fromJsonNames จะไม่แปลงชื่อช่อง */
export const parseQuery = <T>(schema: z.ZodType<T>, query: unknown): T =>
  parse(schema, fromJsonNames({ ...(query as object) }));
