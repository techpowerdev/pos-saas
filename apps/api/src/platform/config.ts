import { z } from 'zod';

const databaseUrl = z.string().regex(/^postgres(ql)?:\/\//);

const configSchema = z.object({
  /** ต้องเป็นบทบาท pos_app เพราะเจ้าของตารางข้ามการแยกข้อมูลร้านได้ */
  DATABASE_URL: databaseUrl,
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** โฟลเดอร์ไฟล์หน้าเว็บที่ build แล้ว ตอนพัฒนาไม่ต้องตั้ง เพราะ Vite ส่งหน้าเว็บเอง */
  WEB_DIR: z.string().min(1).optional(),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
});

const migrationConfigSchema = z.object({
  /** บทบาท pos_owner ต่อตรงกับฐานข้อมูล ไม่ผ่านตัวรวมการเชื่อมต่อ */
  MIGRATION_DATABASE_URL: databaseUrl,
  MIGRATIONS_DIR: z.string().min(1),
});

export type Config = z.infer<typeof configSchema>;
type Env = Record<string, string | undefined>;

export const loadConfig = (env: Env): Config => load(configSchema, env);

export const loadMigrationConfig = (env: Env) => load(migrationConfigSchema, env);

function load<T>(schema: z.ZodType<T>, env: Env): T {
  const result = schema.safeParse(env);
  if (result.success) return result.data;
  // บอกแค่ชื่อตัวแปร ห้ามพิมพ์ค่า เพราะ DATABASE_URL มีรหัสผ่าน
  const names = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
  throw new Error(`ตัวแปรแวดล้อมขาดหรือไม่ถูกต้อง: ${names.join(', ')}`);
}
