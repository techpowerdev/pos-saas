import { promptpayIdSchema, thaiMobileSchema } from '@pos/core';
import { z } from 'zod';

const databaseUrl = z.string().regex(/^postgres(ql)?:\/\//);

const phoneList = z
  .string()
  .default('')
  .transform((text) => text.split(',').filter((phone) => phone.trim() !== ''))
  .pipe(z.array(thaiMobileSchema));

/** ค่าที่ต้องตั้งครบหรือไม่ตั้งเลย */
const OFFER_NAMES = [
  'MEMBERSHIP_MONTH_SATANG',
  'MEMBERSHIP_YEAR_SATANG',
  'MEMBERSHIP_PROMPTPAY_ID',
  'MEMBERSHIP_PAYEE_NAME',
] as const;
const price = z.coerce.number().int().positive().optional();

const LOCAL_HOSTS = ['localhost', '127.0.0.1'];
/** เครื่องพัฒนาหรือชุดทดสอบ ไม่ใช่ที่ร้านจริงใช้ */
export const isLocalOrigin = (origin: string): boolean =>
  LOCAL_HOSTS.some((host) => URL.parse(origin)?.hostname === host);

const configSchema = z
  .object({
    /** ต้องเป็นบทบาท pos_app เพราะเจ้าของตารางข้ามการแยกข้อมูลร้านได้ */
    DATABASE_URL: databaseUrl,
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /** โฟลเดอร์ไฟล์หน้าเว็บที่ build แล้ว ตอนพัฒนาไม่ต้องตั้ง เพราะ Vite ส่งหน้าเว็บเอง */
    WEB_DIR: z.string().min(1).optional(),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
    /** ต้องเป็นบทบาท pos_auth */
    AUTH_DATABASE_URL: databaseUrl,
    /** กุญแจของรหัส SMS และรหัสจับคู่ เปลี่ยนแล้วรหัสที่ยังไม่ได้ใช้จะใช้ไม่ได้ */
    AUTH_SECRET: z.string().min(32),
    /** ที่อยู่ของแอปที่ผู้ใช้เปิด เช่น https://pos.example คำขอจากที่อื่นถูกปฏิเสธ */
    APP_ORIGIN: z.url().refine((url) => URL.parse(url)?.origin === url),
    /** log = ตัวส่งจำลอง ใช้ได้เฉพาะเครื่องตัวเอง, trial = ระบบทดลอง ใช้คู่กับ TRIAL_PHONES */
    SMS_PROVIDER: z.enum(['log', 'trial']),
    /** เบอร์ที่ขอรหัสได้ในระบบทดลอง คั่นด้วยจุลภาค */
    TRIAL_PHONES: phoneList,
    OTP_DAILY_LIMIT: z.coerce.number().int().positive(),
    /** IP ของตัวกลางของโฮสต์ที่อยู่หน้า API เช่น 10.0.0.0/8 ถ้าไม่ตั้ง ผู้ใช้ทุกคนจะถูกนับเป็น IP เดียวกัน */
    TRUSTED_PROXIES: z.string().min(1).optional(),
    /** ต้องเป็นบทบาท pos_billing */
    BILLING_DATABASE_URL: databaseUrl,
    TRIAL_DAYS: z.coerce.number().int().positive(),
    /** ราคาและบัญชีที่รับค่าสมาชิก ถ้าไม่ตั้ง หน้าจ่ายจะบอกให้ติดต่อทีมงาน */
    MEMBERSHIP_MONTH_SATANG: price,
    MEMBERSHIP_YEAR_SATANG: price,
    MEMBERSHIP_PROMPTPAY_ID: promptpayIdSchema.optional(),
    MEMBERSHIP_PAYEE_NAME: z.string().trim().min(1).optional(),
    /** เบอร์ของทีมงานที่ยืนยันค่าสมาชิกได้ คั่นด้วยจุลภาค ถ้าไม่ตั้งจะไม่มีใครเข้าหน้านั้นได้ */
    OPERATOR_PHONES: phoneList,
    /** กุญแจที่ตัวส่งต่อหน้า API แนบมา ถ้าตั้งไว้จะไม่รับคำขอที่ยิงตรง และไม่ต้องตั้ง TRUSTED_PROXIES */
    FRONT_PROXY_KEY: z.string().min(32).optional(),
    /** ชื่อตัวแปรที่โฮสต์ใส่รหัส commit ให้ ใช้บอกใน /healthz ว่ารุ่นไหนทำงานอยู่ */
    COMMIT_VARIABLE: z.string().min(1).optional(),
  })
  .refine((config) => config.SMS_PROVIDER !== 'log' || isLocalOrigin(config.APP_ORIGIN), {
    path: ['SMS_PROVIDER'],
  })
  .refine((config) => config.SMS_PROVIDER !== 'trial' || config.TRIAL_PHONES.length > 0, {
    path: ['TRIAL_PHONES'],
  })
  .superRefine((config, context) => {
    const missing = OFFER_NAMES.filter((name) => config[name] === undefined);
    if (missing.length === OFFER_NAMES.length) return;
    for (const name of missing) context.addIssue({ code: 'custom', path: [name] });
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
