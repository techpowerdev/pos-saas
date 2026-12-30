import {
  claimResultSchema,
  type TicketChanges,
  type TicketClaim,
  ticketChangesSchema,
  usesTables,
} from '@pos/core';
import { fetchJson } from '../platform/index.ts';
import type { DeviceDatabase } from './database.ts';
import { readDeviceAccess } from './device-access.ts';
import { errorCode, NotFinished } from './exchange.ts';
import { withLocalErrors } from './local-error.ts';
import { type Repeating, repeat } from './repeat.ts';
import { saleTime } from './sale-clock.ts';
import {
  applyTicketChanges,
  readTicketCursor,
  readTicketsAt,
  saveTicketsAt,
  type TicketCursor,
} from './ticket-changes.ts';
import { pendingOf, rootIn, ticketTables } from './ticket-rows.ts';
import { countTickets, readClaim } from './tickets.ts';

/** ระหว่างดูโต๊ะ พนักงานต้องเห็นงานของเครื่องอื่นภายใน 5 วินาที (ADR R3-02) */
const WATCHED_MS = 3000;
const UNWATCHED_MS = 30_000;
/** เน็ตกลับมาแล้วต้องไม่รอนาน */
const LONGEST_RETRY_MS = 15_000;
const POLL_TIMEOUT_MS = 10_000;
/** ลูกค้ายืนรอจ่ายเงินอยู่ */
const CLAIM_WAIT_MS = 3000;
/** เขียนลงเครื่องไม่บ่อยกว่านี้เมื่อไม่มีอะไรเปลี่ยน */
const SAVE_ANSWER_MS = 60_000;

/** โต๊ะที่เห็นอยู่เป็นข้อมูลปัจจุบันหรือไม่ */
export type TicketFreshness = {
  isStale: boolean;
  /** ครั้งล่าสุดที่เซิร์ฟเวอร์บอก (มิลลิวินาที) `null` คือยังไม่เคย */
  answeredAt: number | null;
};

let freshness: TicketFreshness = { isStale: false, answeredAt: null };
const listeners = new Set<() => void>();
let savedAt = 0;
let failures = 0;

export const ticketFreshness = {
  read: () => freshness,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

function setFreshness(next: TicketFreshness): void {
  // เวลาที่ใหม่ขึ้นไม่เปลี่ยนจอเมื่อข้อมูลยังเป็นปัจจุบัน
  const isShown = next.isStale !== freshness.isStale || next.isStale;
  freshness = next;
  if (isShown) for (const listener of listeners) listener();
}

async function noteAnswer(database: DeviceDatabase): Promise<void> {
  const now = saleTime();
  failures = 0;
  setFreshness({ isStale: false, answeredAt: now });
  if (Math.abs(now - savedAt) < SAVE_ANSWER_MS) return;
  savedAt = now;
  // จดเวลาไม่ได้ก็ยังใช้โต๊ะที่ได้มา
  await saveTicketsAt(database, now).catch(() => {});
}

/** ไปไม่ถึงเซิร์ฟเวอร์คือไม่มีเน็ตทันที ส่วนเซิร์ฟเวอร์ที่ตอบว่าไม่ว่างครั้งเดียวยังไม่ต้องเตือน */
async function noteFailure(database: DeviceDatabase, error: unknown): Promise<void> {
  failures += 1;
  if (error instanceof NotFinished && failures < 2) return;
  const answeredAt = freshness.answeredAt ?? (await readTicketsAt(database).catch(() => null));
  setFreshness({ isStale: true, answeredAt });
}

async function applyReply(database: DeviceDatabase, changes: TicketChanges, cursor: TicketCursor) {
  if (!(await applyTicketChanges(database, changes, cursor))) {
    throw new NotFinished('กำลังส่งงานเดิมซ้ำ');
  }
  await noteAnswer(database);
}

const claimLock = (database: DeviceDatabase) => `pos-ticket-claim-${database.name}`;

/** ถือไว้ตั้งแต่ขอจองจนเปิดหน้าคิดเงินเสร็จ การจองที่ยังไม่มีบิลบนจอจึงไม่ถูกเลิกกลางคัน */
export const withClaimLock = <T>(database: DeviceDatabase, work: () => Promise<T>): Promise<T> =>
  navigator.locks.request(claimLock(database), work) as Promise<T>;

/** รหัสโต๊ะของบิลที่ปิดแล้วแต่ยังไม่ส่ง */
const readClosingTables = async (database: DeviceDatabase): Promise<unknown[]> =>
  (await pendingOf(database, 'order.create').toArray()).map(
    ({ payload }) => (payload as { table?: { id?: unknown } } | null)?.table?.id,
  );

type LeftClaim = { ticketId: string; claimedAt: string };

/** บิลที่เครื่องนี้จองไว้แต่ไม่ได้คิดเงินอยู่ เช่น กดออก หรือคำตอบของการจองมาช้า */
const readLeftClaims = (database: DeviceDatabase): Promise<LeftClaim[]> =>
  withLocalErrors(() =>
    database.transaction('r', ticketTables(database), async () => {
      const { deviceId } = await database.requireActiveDevice();
      const rows = new Map((await database.tickets.toArray()).map((row) => [row.id, row]));
      const claimed = [...rows.values()].filter(({ claim }) => claim?.deviceId === deviceId);
      if (claimed.length === 0) return [];
      const cartTable = await database.readState('cartTable');
      const paying = cartTable?.mode === 'pay' && rootIn(rows, cartTable.ticketId)?.id;
      // บิลที่ปิดแล้วแต่ยังไม่ถึงเซิร์ฟเวอร์ ถ้าเลิกจองตอนนี้อีกเครื่องจะเก็บเงินซ้ำได้
      const closing = await readClosingTables(database);
      // บิลที่ปิดก่อนย้ายบอกโต๊ะเดิม รอให้ถึงเซิร์ฟเวอร์ตามลำดับก่อน
      if ((await pendingOf(database, 'ticket.move').count()) > 0) return [];
      return claimed
        .filter(({ id, tableId }) => id !== paying && !closing.includes(tableId))
        .flatMap(({ id, claim }) => (claim ? { ticketId: id, claimedAt: claim.claimedAt } : []));
    }),
  );

const forgetClaim = (database: DeviceDatabase, { ticketId, claimedAt }: LeftClaim): Promise<void> =>
  withLocalErrors(() =>
    database.transaction('rw', database.state, database.tickets, async () => {
      const { deviceId } = await database.requireActiveDevice();
      const ticket = await database.tickets.get(ticketId);
      if (ticket?.claim?.deviceId === deviceId && ticket.claim.claimedAt === claimedAt) {
        await database.tickets.put({ ...ticket, claim: null });
      }
    }),
  );

async function releaseLeft(database: DeviceDatabase): Promise<void> {
  if ((await readLeftClaims(database)).length === 0) return;
  await navigator.locks.request(claimLock(database), { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    for (const left of await readLeftClaims(database)) {
      // คำขอที่ไปถึงช้าต้องไม่เลิกการจองครั้งใหม่ของเครื่องนี้
      const claimedAt = encodeURIComponent(left.claimedAt);
      const path = `/v1/tickets/${left.ticketId}/claim?claimed_at=${claimedAt}`;
      const { ok, status } = await fetchJson('DELETE', path, { timeoutMs: CLAIM_WAIT_MS });
      if (!ok) throw new NotFinished(`release ${status}`);
      await forgetClaim(database, left);
    }
  });
}

/** ร้านที่ไม่ใช้โต๊ะไม่ต้องถาม เว้นแต่ยังมีโต๊ะค้างจากก่อนปิดสวิตช์ */
async function hasTables(database: DeviceDatabase): Promise<boolean> {
  const shop = await withLocalErrors(() => database.shops.toCollection().first());
  return (shop && usesTables(shop)) || (await countTickets(database)) > 0;
}

const lastSavedQuery = ({ lastSavedOpId }: TicketCursor) =>
  lastSavedOpId === undefined ? '' : `last_saved_op_id=${lastSavedOpId}`;

async function pollTickets(
  database: DeviceDatabase,
  { sendNow, noteRevoked }: Pick<TicketSyncOptions, 'sendNow' | 'noteRevoked'>,
  hasSent = false,
): Promise<void> {
  const cursor = await readTicketCursor(database);
  const path = `/v1/tickets?since=${cursor.since}&${lastSavedQuery(cursor)}`;
  const { ok, status, result } = await fetchJson('GET', path, { timeoutMs: POLL_TIMEOUT_MS });
  /** เซิร์ฟเวอร์ถูกกู้ย้อน ต้องได้งานเดิมคืนก่อน ไม่งั้นโต๊ะที่จ่ายแล้วกลับมา หรือโต๊ะที่มีลูกค้าหายจากจอ */
  const sendFirst = async () => {
    if (!(await sendNow())) throw new NotFinished('ส่งงานเดิมซ้ำยังไม่ครบ');
    return pollTickets(database, { sendNow, noteRevoked }, true);
  };
  if (!ok) {
    const code = errorCode(result);
    if (code === 'operations_lost' && !hasSent) return sendFirst();
    if (code === 'device_revoked') await noteRevoked();
    throw new NotFinished(`tickets ${status}`, { code });
  }
  const changes = ticketChangesSchema.parse(result);
  // เครื่องที่ไม่มีงานหายก็ยังต้องรอ เซิร์ฟเวอร์รุ่นเก่าไม่ตอบ operations_lost
  if (changes.rev < cursor.rev && !hasSent) return sendFirst();
  await applyReply(database, changes, cursor);
}

let watchers = 0;
let current: { polling: Repeating; sendNow: () => Promise<boolean> } | null = null;

/** ถามโต๊ะทันที ใช้หลังทำสิ่งที่เครื่องอื่นรอเห็น */
export const pollTicketsNow = (): Promise<boolean> =>
  current?.polling.now() ?? Promise.resolve(false);

/** เรียกตอนเปิดจอที่แสดงโต๊ะ คืนฟังก์ชันสำหรับเลิกดู */
export function watchTickets(): () => void {
  watchers += 1;
  if (watchers === 1) void pollTicketsNow();
  return () => {
    watchers -= 1;
  };
}

type TicketSyncOptions = {
  /** ส่งงานที่ค้างทันที */
  sendNow: () => Promise<boolean>;
  stopWhenOver: (work: (isFull: boolean) => Promise<void>) => (isFull: boolean) => Promise<void>;
  noteRevoked: () => Promise<void>;
};

/** รับโต๊ะจากเครื่องอื่นเป็นรอบ แยกจากการดึงข้อมูลร้าน การดึงที่ช้าจึงไม่ทำให้โต๊ะค้าง */
export function startTicketSync(
  database: DeviceDatabase,
  { sendNow, stopWhenOver, noteRevoked }: TicketSyncOptions,
): Pick<Repeating, 'now' | 'stop'> {
  const polling = repeat({
    lockName: `pos-sync-tickets-${database.name}`,
    intervalMs: () => (watchers > 0 ? WATCHED_MS : UNWATCHED_MS),
    longestRetryMs: LONGEST_RETRY_MS,
    work: stopWhenOver(async () => {
      // ปิดจออยู่ไม่ต้องถาม เปิดจอแล้วตัวซิงก์ถามใหม่ทันที
      if (document.visibilityState === 'hidden') return;
      if ((await readDeviceAccess(database)).revoked || !(await hasTables(database))) return;
      try {
        await pollTickets(database, { sendNow, noteRevoked });
      } catch (error) {
        await noteFailure(database, error);
        throw error;
      }
      await releaseLeft(database);
    }),
  });
  const handle = { polling, sendNow };
  current = handle;
  return {
    now: polling.now,
    stop: () => {
      if (current === handle) current = null;
      polling.stop();
    },
  };
}

export type ClaimOutcome = {
  /**
   * `held` คือเครื่องอื่นกำลังคิดเงิน `gone` คือไม่เหลือรายการที่ต้องจ่าย
   * `unanswered` คือไม่ได้คำตอบทันเวลา หรือเซิร์ฟเวอร์ยังไม่มีรายการนั้น มีแต่ข้อมูลในเครื่อง
   */
  name: 'claimed' | 'held' | 'gone' | 'unanswered';
};

type ClaimRequest = {
  ticketId: string;
  tableId: string;
  staffId: string;
  /** การจองของเครื่องอื่นที่คนขายเห็นก่อนกดคิดเงินแทน */
  takeOver: TicketClaim | null;
};

/** บิลก่อนหน้าของโต๊ะนี้ก็ต้องถึงก่อน เพราะเซิร์ฟเวอร์เลิกการจองของเครื่องนี้เมื่อได้บิล */
const hasUnsent = (database: DeviceDatabase, tableId: string): Promise<boolean> =>
  withLocalErrors(async () => {
    const unsent = await Promise.all(
      ['ticket.order', 'ticket.cancel', 'ticket.move'].map((type) =>
        pendingOf(database, type).count(),
      ),
    );
    return (
      unsent.some((count) => count > 0) || (await readClosingTables(database)).includes(tableId)
    );
  });

/** จองโต๊ะก่อนคิดเงิน เรียกใน `withClaimLock` ตอบภายใน 3 วินาทีเสมอ */
export async function claimTicket(
  database: DeviceDatabase,
  { ticketId, tableId, staffId, takeOver }: ClaimRequest,
): Promise<ClaimOutcome> {
  const until = performance.now() + CLAIM_WAIT_MS;
  const left = () => Math.max(1, Math.round(until - performance.now()));
  // เครื่องอื่นต้องเห็นรายการครบก่อน และบิลต้องไม่ถูกคิดเงินโดยขาดรายการของเครื่องนี้
  if (await hasUnsent(database, tableId)) {
    await Promise.race([current?.sendNow(), new Promise((resolve) => setTimeout(resolve, left()))]);
    if (await hasUnsent(database, tableId)) return { name: 'unanswered' };
  }
  const cursor = await readTicketCursor(database);
  const seen = takeOver && { deviceId: takeOver.deviceId, claimedAt: takeOver.claimedAt };
  const path = `/v1/tickets/${ticketId}/claim?${lastSavedQuery(cursor)}`;
  const reply = await fetchJson('POST', path, {
    body: { since: cursor.since, staffId, takeOver: seen },
    timeoutMs: left(),
  }).catch(() => null);
  if (reply && errorCode(reply.result) === 'operations_lost') void pollTicketsNow();
  const result = reply?.ok ? claimResultSchema.safeParse(reply.result).data : undefined;
  if (!result) return { name: 'unanswered' };
  if (result.changes.rev < cursor.rev) {
    // เซิร์ฟเวอร์ถูกกู้ย้อน คำตอบนี้ยังไม่รู้รายการที่หาย
    void pollTicketsNow();
    return { name: 'unanswered' };
  }
  try {
    await applyReply(database, result.changes, cursor);
  } catch (error) {
    if (error instanceof NotFinished) return { name: 'unanswered' };
    throw error;
  }
  if (result.isClaimed) return { name: 'claimed' };
  const { claim, isOpen } = await readClaim(database, ticketId);
  if (claim) return { name: 'held' };
  // เซิร์ฟเวอร์ว่าจ่ายครบแล้ว แต่ในเครื่องยังมีรอบที่ถูกกัก ต้องเก็บเงินรอบนั้นได้
  return isOpen ? { name: 'unanswered' } : { name: 'gone' };
}
