import { expect, it } from 'vitest';
import { findAttention, MIN_FREE_BYTES } from './attention.ts';
import type { SyncStatus } from './contact.ts';

const now = Date.parse('2026-12-24T12:00:00Z');
const day = 86_400_000;
const calm: SyncStatus = {
  pending: 3,
  resending: 0,
  oldestPendingAt: now - day,
  stuck: 0,
  quarantined: 0,
  contactAt: now - 14 * day,
  clockSkewMs: null,
  offline: { level: 'ok' },
  previous: { waiting: 5, stuck: 0, refused: 0, otherShop: 5 },
} as SyncStatus;
const storage = { persisted: true, usageBytes: 100, quotaBytes: 100 + MIN_FREE_BYTES };

it('ค้างครบ 24 ชั่วโมงพอดีและเหลือพื้นที่ 20 MB พอดี ยังไม่ต้องดูแล', () => {
  expect(findAttention(calm, storage, now)).toEqual([]);
});

it.each([
  ['pending_too_long', { oldestPendingAt: now - day - 1 }],
  ['wrong_clock', { clockSkewMs: -400_000 }],
  ['stuck', { stuck: 1 }],
  ['previous_refused', { previous: { ...calm.previous, refused: 1 } }],
  ['stuck', { previous: { ...calm.previous, stuck: 1 } }],
  ['quarantined', { quarantined: 1 }],
])('%s', (name, change) => {
  expect(findAttention({ ...calm, ...change }, storage, now)).toEqual([name]);
});

it('พื้นที่เหลือน้อย และไม่เตือนเมื่อเบราว์เซอร์ไม่บอกพื้นที่', () => {
  expect(findAttention(calm, { ...storage, usageBytes: 101 }, now)).toEqual(['storage_low']);
  const unknown = { persisted: false, usageBytes: undefined, quotaBytes: undefined };
  expect(findAttention(calm, unknown, now)).toEqual([]);
  expect(findAttention(calm, null, now)).toEqual([]);
});

it('ไม่มีงานค้าง ไม่นับว่าค้างนาน', () => {
  expect(findAttention({ ...calm, pending: 0, oldestPendingAt: null }, storage, now)).toEqual([]);
});
