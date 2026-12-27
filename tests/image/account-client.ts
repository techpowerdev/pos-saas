import { randomInt } from 'node:crypto';
import { fromJsonNames, toJsonNames } from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../apps/api/src/app.ts';
import {
  createAuthDatabase,
  createBillingDatabase,
  createDatabase,
} from '../../apps/api/src/platform/index.ts';
import { databaseUrl } from './database.ts';

export const appOrigin = 'http://localhost';

export const trialDays = 14;
export const membershipOffer = {
  promptpayId: '0800000000',
  payeeName: 'ผู้รับเงินสมมติ',
  amounts: { month: 10_000, year: 100_000 },
};

type Sms = { phone: string; text: string };

/** API ตัวจริงกับ PostgreSQL ตัวจริง ต่างจาก image แค่ดักข้อความ SMS และ log ได้ */
export function startApp(overrides: Partial<Parameters<typeof createApp>[0]> = {}) {
  const sms: Sms[] = [];
  const log: string[] = [];
  const database = createDatabase(databaseUrl('pos_app'), () => {});
  const auth = createAuthDatabase(databaseUrl('pos_auth'), () => {});
  const billing = createBillingDatabase(databaseUrl('pos_billing'), () => {});
  /** เพิ่มเบอร์แบบ +66 ภายหลังได้ */
  const operatorPhones: string[] = [];
  const app = createApp({
    database,
    auth,
    billing,
    operatorPhones,
    trialDays,
    membershipOffer,
    authSecret: 'test-only-test-only-test-only-test-only',
    appOrigin,
    otpDailyLimit: 1_000_000,
    logLevel: 'info',
    logStream: { write: (line) => log.push(line) },
    // ชุดทดสอบใส่ IP ที่ต่างกันได้ จึงไม่ติดเพดานของกันและกัน
    trustedProxies: '127.0.0.1',
    sendSms: async (phone, text) => {
      sms.push({ phone, text });
    },
    ...overrides,
  });
  const close = async () => {
    await app.close();
    await Promise.all([database.close(), auth.close(), billing.close()]);
  };
  return { app, database, auth, billing, operatorPhones, sms, log, close };
}

// สุ่มจุดเริ่ม เพราะทุกไฟล์ทดสอบใช้ฐานข้อมูลเดียวกัน แต่เริ่มนับใหม่ทุกไฟล์
let lastPhone = randomInt(10_000_000, 99_000_000);
export const newPhone = () => `08${(++lastPhone).toString()}`;
const network = `10.${randomInt(256)}`;
let lastIp = 0;
const newIp = () => `${network}.${Math.floor(++lastIp / 250)}.${lastIp % 250}`;

type Reply<T> = { status: number; body: T; setCookie: string[] };

/** เบราว์เซอร์หนึ่งตัว จำคุกกี้เหมือนของจริง */
export class Client {
  readonly cookies = new Map<string, string>();
  readonly ip = newIp();
  private readonly app: FastifyInstance;
  private readonly origin: string;

  constructor(app: FastifyInstance, origin = appOrigin) {
    this.app = app;
    this.origin = origin;
  }

  // biome-ignore lint/suspicious/noExplicitAny: คำตอบต่างกันทุก API และชุดทดสอบตรวจค่าเอง
  async send<T = any>(
    method: string,
    url: string,
    payload?: object,
    headers: Record<string, string> = {},
  ): Promise<Reply<T>> {
    const response = await this.app.inject({
      method: method as 'GET',
      url,
      headers: {
        ...headers,
        origin: this.origin,
        'x-forwarded-for': this.ip,
        cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      },
      ...(payload && { payload: toJsonNames(payload) as object }),
    });
    const setCookie = [response.headers['set-cookie'] ?? []].flat();
    for (const cookie of setCookie) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    // ทุกคำตอบของทุก API ต้องเป็น snake_case
    if (/"[a-z_]*[A-Z]\w*":/.test(response.body)) throw new Error(`${url} ตอบชื่อช่องผิดแบบ`);
    const body = fromJsonNames(response.json()) as T;
    return { status: response.statusCode, body, setCookie };
  }

  get = (url: string) => this.send('GET', url);
  post = (url: string, payload?: object) => this.send('POST', url, payload);
  patch = (url: string, payload: object) => this.send('PATCH', url, payload);
  put = (url: string, payload: object) => this.send('PUT', url, payload);
  delete = (url: string) => this.send('DELETE', url);

  copy(): Client {
    const copy = new Client(this.app, this.origin);
    for (const [name, value] of this.cookies) copy.cookies.set(name, value);
    return copy;
  }
}

export const ownerPin = '482915';
export const newShop = {
  name: 'ร้านสมมติ',
  businessType: 'cafe',
  vat: { registered: false },
  ownerName: 'เจ้าของสมมติ',
  idCardName: 'นายสมมติ ตัวอย่าง',
  pin: ownerPin,
};

export function createHelpers({ app, sms }: Pick<ReturnType<typeof startApp>, 'app' | 'sms'>) {
  const lastCode = () => /\d{6}/.exec(sms.at(-1)?.text ?? '')?.[0] ?? '';

  async function signIn(client: Client, phone: string) {
    const { body } = await client.post('/v1/auth/otp', { phone });
    return client.post('/v1/auth/otp/verify', {
      challengeId: body.challengeId,
      code: lastCode(),
    });
  }

  /** เจ้าของที่มีร้านแล้วบนมือถือตัวเอง */
  async function openShop() {
    const phone = newPhone();
    const owner = new Client(app);
    await signIn(owner, phone);
    const { body: shop } = await owner.post('/v1/shops', newShop);
    const { body } = await owner.get('/v1/registers');
    const { body: people } = await owner.get('/v1/staff');
    return {
      phone,
      owner,
      shopId: shop.id as string,
      registerId: body.registers[0].id as string,
      ownerId: people.staff[0].id as string,
    };
  }

  async function newCode(owner: Client, registerId: string): Promise<string> {
    const { body } = await owner.post('/v1/devices/enrollment-codes', { registerId });
    return body.code;
  }

  async function enroll(owner: Client, registerId: string) {
    const device = new Client(app);
    const code = await newCode(owner, registerId);
    const { body } = await device.post('/v1/devices/enroll', { code, label: 'แท็บเล็ตสมมติ' });
    return { device, deviceId: body.deviceId as string };
  }

  return { lastCode, signIn, openShop, newCode, enroll };
}
