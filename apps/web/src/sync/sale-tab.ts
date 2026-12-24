import type { DeviceDatabase } from './database.ts';
import { withLocalErrors } from './local-error.ts';

/** รหัสของแท็บนี้ เปลี่ยนทุกครั้งที่โหลดหน้า */
export const TAB_ID = crypto.randomUUID();

/** แท็บที่เพิ่งปิดหรือโหลดใหม่คืนสิทธิ์ช้ากว่าหน้าใหม่เปิดเล็กน้อย จึงรอก่อนบอกว่ามีแท็บอื่น */
const WAIT_MS = 500;

export type SaleTabState =
  | { name: 'opening' | 'elsewhere' | 'failed' }
  /** `isResumed` คือไม่มีแท็บอื่นขายคั่นตั้งแต่แท็บนี้ขายครั้งก่อน */
  | { name: 'selling'; isResumed: boolean };

export type SaleTabHold = {
  /** แย่งสิทธิ์จากแท็บที่ขายอยู่ */
  takeOver: () => void;
  /** เริ่มขอสิทธิ์ใหม่ เมื่อขอไม่สำเร็จหรือการเขียนถูกปฏิเสธด้วย `tab_replaced` */
  restart: () => void;
  release: () => void;
};

/** ไม่เขียนซ้ำเมื่อเป็นของแท็บนี้อยู่แล้ว พื้นที่เต็มแล้วไปหน้าอื่นจึงกลับมาขายต่อได้ */
function claimSaleTab(database: DeviceDatabase): Promise<boolean> {
  return withLocalErrors(() =>
    database.transaction('rw', database.state, async () => {
      await database.requireActiveDevice();
      const isResumed = (await database.readState('saleTab')) === TAB_ID;
      if (!isResumed) await database.writeState('saleTab', TAB_ID);
      return isResumed;
    }),
  );
}

/**
 * ขอเป็นแท็บเดียวที่ขายได้ และถือไว้จนกว่าจะ `release` หรือถูกแย่ง (ADR A5-02)
 * ล็อกของเบราว์เซอร์บอกว่าแท็บอื่นยังเปิดอยู่หรือไม่ ส่วน `saleTab` กันแท็บที่เพิ่งตื่นเขียนทับ
 */
export function holdSaleTab(
  database: DeviceDatabase,
  onChange: (state: SaleTabState) => void,
): SaleTabHold {
  /** คำขอล่าสุด ยกเลิกแล้วคืนสิทธิ์ทันทีถ้าได้ไปแล้ว */
  let current: AbortController | null = null;
  let isHolding = false;

  const cancel = () => {
    current?.abort();
    current = null;
    isHolding = false;
  };

  const request = async (steal: boolean) => {
    cancel();
    const mine = new AbortController();
    current = mine;
    const { signal } = mine;
    const timer = setTimeout(() => onChange({ name: 'elsewhere' }), WAIT_MS);
    signal.addEventListener('abort', () => clearTimeout(timer));
    try {
      // เบราว์เซอร์ไม่รับ signal คู่กับ steal
      const options = steal ? { steal } : { signal };
      await navigator.locks.request(`pos-sale-${database.name}`, options, async () => {
        clearTimeout(timer);
        if (signal.aborted) return;
        isHolding = true;
        const isResumed = await claimSaleTab(database);
        if (signal.aborted) return;
        onChange({ name: 'selling', isResumed });
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
      });
    } catch (error) {
      if (signal.aborted) return;
      cancel();
      const isStolen = error instanceof DOMException && error.name === 'AbortError';
      onChange({ name: isStolen ? 'elsewhere' : 'failed' });
      if (isStolen) waitIfVisible();
    }
  };

  /** ต่อคิวเฉพาะแท็บที่คนดูอยู่ แท็บเบื้องหลังจึงไม่ได้สิทธิ์ไปโดยไม่มีใครเห็น */
  const waitIfVisible = () => {
    if (isHolding) return;
    if (document.visibilityState === 'visible') void request(false);
    else cancel();
  };
  document.addEventListener('visibilitychange', waitIfVisible);
  waitIfVisible();

  return {
    takeOver: () => void request(true),
    restart: () => {
      cancel();
      onChange({ name: 'opening' });
      waitIfVisible();
    },
    release: () => {
      document.removeEventListener('visibilitychange', waitIfVisible);
      cancel();
    },
  };
}
