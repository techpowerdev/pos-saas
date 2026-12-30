import { randomBytes } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';
import { Client, newPhone, startApp } from './account-client.ts';

const invited = newPhone();
const key = randomBytes(24).toString('base64url');
const server = startApp({
  sendSms: undefined,
  trialPhones: [invited.replace(/^0/, '+66')],
  frontProxyKey: key,
});
const { app, log } = server;
afterAll(server.close);

/** สิ่งที่ตัวส่งต่อแนบมา */
const from = (ip: string) => ({ 'x-pos-proxy-key': key, 'x-pos-client-ip': ip });
const askCode = (ip: string, phone: string) =>
  new Client(app).send('POST', '/v1/auth/otp', { phone }, from(ip));
const newIp = () =>
  `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::1`;

it('ผู้ทดลองเข้าใช้ด้วยรหัสจาก log ซึ่งไม่มีเบอร์เต็ม', async () => {
  const client = new Client(app);
  const ip = newIp();
  const { body } = await client.send('POST', '/v1/auth/otp', { phone: invited }, from(ip));
  const line = log.find((text) => text.includes('trial sms')) ?? '';
  expect(line).toContain(invited.slice(-4));
  expect(log.join('')).not.toContain(invited.slice(1));
  const code = /คือ (\d{6})/.exec(line)?.[1];
  const answer = { challengeId: body.challengeId, code };
  const verified = await client.send('POST', '/v1/auth/otp/verify', answer, from(ip));
  expect(verified.status).toBe(200);
  expect(client.cookies.has('__Host-pos_session')).toBe(true);
});

it('เบอร์นอกรายชื่อขอรหัสไม่ได้ ไม่มีรหัสใน log และไม่บอกว่ารหัสอยู่ที่ไหน', async () => {
  const before = log.length;
  const refused = await askCode(newIp(), newPhone());
  expect(refused).toMatchObject({ status: 403, body: { code: 'phone_not_invited' } });
  expect(refused.body.message).not.toMatch(/log|Render/i);
  expect(log.slice(before).join('')).not.toContain('trial sms');
});

it('นับแต่ละเครือข่ายแยกกัน และคนนอกไล่หาเบอร์ในรายชื่อได้จำกัด', async () => {
  const ip = newIp();
  for (let i = 0; i < 30; i++) {
    expect((await askCode(ip, newPhone())).body.code).toBe('phone_not_invited');
  }
  expect((await askCode(ip, newPhone())).body.code).toBe('otp_limit');
  expect((await askCode(newIp(), newPhone())).body.code).toBe('phone_not_invited');
});
