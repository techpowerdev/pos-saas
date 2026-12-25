import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from './errors.ts';

export type ShareLimits = {
  /** งานพร้อมกันของร้านหนึ่ง */
  perShop: number;
  /** งานหนักพร้อมกันของร้านหนึ่ง นับรวมใน `perShop` */
  heavyPerShop: number;
  /** งานหนักพร้อมกันของทุกร้านรวมกัน */
  heavyTotal: number;
  maxWaitMs: number;
};

/** `heavy` คืองานที่อ่านหรือเขียนข้อมูลมาก เช่น รายงานและการนำเข้า */
export type ShopWork = { shopId: string; heavy: boolean };

export type ShopShare = <T>(work: ShopWork, run: () => Promise<T>) => Promise<T>;

type Waiting = ShopWork & { start: () => void };

const busy = () => new AppError(503, 'shop_busy', 'ร้านนี้มีงานที่กำลังทำอยู่หลายงาน กรุณารอสักครู่แล้วลองใหม่');

/** แบ่งการเชื่อมต่อให้ทุกร้าน งานที่เกินส่วนแบ่งรอตามลำดับที่มา โดยไม่ขวางงานของร้านอื่น */
export function createShopShare(limits: ShareLimits): ShopShare {
  /** ร้านที่ไม่มีงานไม่อยู่ในนี้ */
  const running = new Map<string, { total: number; heavy: number }>();
  let heavyTotal = 0;
  const queue = new Set<Waiting>();
  const inside = new AsyncLocalStorage<true>();

  const canStart = ({ shopId, heavy }: ShopWork) => {
    const shop = running.get(shopId) ?? { total: 0, heavy: 0 };
    if (shop.total >= limits.perShop) return false;
    return !heavy || (shop.heavy < limits.heavyPerShop && heavyTotal < limits.heavyTotal);
  };
  const add = ({ shopId, heavy }: ShopWork, change: 1 | -1) => {
    const shop = running.get(shopId) ?? { total: 0, heavy: 0 };
    shop.total += change;
    if (heavy) {
      shop.heavy += change;
      heavyTotal += change;
    }
    if (shop.total === 0) running.delete(shopId);
    else running.set(shopId, shop);
  };
  const startWaiting = () => {
    for (const waiting of queue) {
      if (!canStart(waiting)) continue;
      queue.delete(waiting);
      add(waiting, 1);
      waiting.start();
    }
  };
  /** สำเร็จเมื่อได้ส่วนแบ่งแล้ว */
  const enter = (work: ShopWork) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        queue.delete(waiting);
        reject(busy());
      }, limits.maxWaitMs);
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const waiting: Waiting = { ...work, start };
      queue.add(waiting);
      startWaiting();
    });

  return async (work, run) => {
    // ถ้ายอมให้ซ้อน งานข้างนอกจะถือส่วนแบ่งไว้ขณะรองานข้างใน และรอกันเองเมื่อเต็ม
    if (inside.getStore()) throw new Error('ห้ามเปิดงานของร้านซ้อนในงานของร้าน');
    await enter(work);
    try {
      return await inside.run(true, run);
    } finally {
      add(work, -1);
      startWaiting();
    }
  };
}
