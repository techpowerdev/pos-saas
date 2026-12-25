import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShopShare, type ShopWork } from './shop-share.ts';

const LIMITS = { perShop: 3, heavyPerShop: 2, heavyTotal: 3, maxWaitMs: 5000 };
const BUSY = { statusCode: 503, code: 'shop_busy' };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

function setup() {
  const share = createShopShare(LIMITS);
  const started: string[] = [];
  /** งานที่ค้างจนกว่าจะสั่งให้จบ */
  const open = (name: string, work: Partial<ShopWork> = {}) => {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const result = share({ shopId: 'a', heavy: false, ...work }, () => {
      started.push(name);
      return promise;
    });
    result.catch(() => {});
    return { result, finish: () => resolve(name), fail: () => reject(new Error(name)) };
  };
  return { share, started, open };
}

describe('ส่วนแบ่งต่อร้าน', () => {
  it('งานที่เกินส่วนแบ่งรอตามลำดับ และไม่ขวางร้านอื่น', async () => {
    const { started, open } = setup();
    const first = open('a1');
    for (const name of ['a2', 'a3', 'a4', 'a5']) open(name);
    open('b1', { shopId: 'b' });
    await settle();
    expect(started).toEqual(['a1', 'a2', 'a3', 'b1']);
    first.finish();
    expect(await first.result).toBe('a1');
    await settle();
    expect(started).toEqual(['a1', 'a2', 'a3', 'b1', 'a4']);
  });

  it('งานหนักเต็มแล้ว งานทั่วไปของร้านเดียวกันที่มาทีหลังยังทำได้', async () => {
    const { started, open } = setup();
    for (const name of ['h1', 'h2', 'h3']) open(name, { heavy: true });
    open('bill');
    await settle();
    expect(started).toEqual(['h1', 'h2', 'bill']);
  });

  it('งานหนักของทุกร้านรวมกันมีเพดาน งานทั่วไปไม่ติดเพดานนี้', async () => {
    const { started, open } = setup();
    const first = open('a', { heavy: true });
    for (const shopId of ['b', 'c', 'd']) open(shopId, { shopId, heavy: true });
    open('bill', { shopId: 'd' });
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'bill']);
    first.finish();
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'bill', 'd']);
  });

  it('รอเกินเวลาตอบ shop_busy โดยไม่เริ่มงาน แม้ว่างทีหลัง', async () => {
    const { started, open } = setup();
    const jobs = ['a1', 'a2', 'a3'].map((name) => open(name));
    const late = open('late');
    await vi.advanceTimersByTimeAsync(LIMITS.maxWaitMs - 1);
    const later = open('later');
    await vi.advanceTimersByTimeAsync(1);
    await expect(late.result).rejects.toMatchObject(BUSY);
    jobs[0]?.finish();
    await settle();
    expect(started).toEqual(['a1', 'a2', 'a3', 'later']);
    // ได้เริ่มแล้วจึงไม่ถูกตัดเมื่อครบเวลารอ
    await vi.advanceTimersByTimeAsync(LIMITS.maxWaitMs);
    later.finish();
    expect(await later.result).toBe('later');
  });

  it('งานที่ล้มคืนส่วนแบ่งทุกครั้ง รวมงานที่ล้มก่อนเริ่มรอ', async () => {
    const { share, started, open } = setup();
    for (let round = 0; round < 10; round += 1) {
      const heavy = round % 2 === 0;
      const job = open('fail', { heavy });
      job.fail();
      await expect(job.result).rejects.toThrow('fail');
      const thrown = share({ shopId: 'a', heavy }, () => {
        throw new Error('ทันที');
      });
      await expect(thrown).rejects.toThrow('ทันที');
    }
    started.length = 0;
    open('h1', { heavy: true });
    open('h2', { heavy: true });
    open('a3');
    await settle();
    expect(started).toEqual(['h1', 'h2', 'a3']);
  });

  it('งานซ้อนในงานถูกปฏิเสธทันที แม้ส่วนแบ่งยังว่าง', async () => {
    const { share } = setup();
    const work = { shopId: 'a', heavy: false };
    await expect(share(work, () => share(work, async () => 1))).rejects.toThrow('ซ้อน');
    // จบงานแรกแล้วเปิดงานใหม่ในคำขอเดียวกันได้
    await share(work, async () => 1);
    expect(await share(work, async () => 2)).toBe(2);
  });
});
