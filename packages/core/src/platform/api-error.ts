import { z } from 'zod';

/** รูปแบบข้อผิดพลาดเดียวที่ทุก API ใช้ `message` เป็นภาษาไทยที่แสดงให้คนขายอ่านได้ */
export const apiErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  request_id: z.string().min(1),
});

export type ApiError = z.infer<typeof apiErrorSchema>;
