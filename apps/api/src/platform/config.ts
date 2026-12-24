import { z } from 'zod';

const configSchema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** โฟลเดอร์ไฟล์หน้าเว็บที่ build แล้ว ตอนพัฒนาไม่ต้องตั้ง เพราะ Vite ส่งหน้าเว็บเอง */
  WEB_DIR: z.string().min(1).optional(),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = configSchema.safeParse(env);
  if (result.success) return result.data;
  // บอกแค่ชื่อตัวแปร ห้ามพิมพ์ค่า เพราะ DATABASE_URL มีรหัสผ่าน
  const names = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
  throw new Error(`ตัวแปรแวดล้อมขาดหรือไม่ถูกต้อง: ${names.join(', ')}`);
}
