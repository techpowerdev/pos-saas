import { useEffect, useRef, useState } from 'react';
import {
  type Cart,
  type DeviceDatabase,
  LocalError,
  type LocalErrorCode,
  readCart,
  saveCart,
} from '../sync/index.ts';

const RETRY_MS = 10_000;

/** บิลที่ยังบันทึกไม่สำเร็จ อยู่นอกหน้าขาย จึงไม่หายเมื่อไปหน้าอื่นแล้วกลับมา */
const unsaved = new WeakMap<DeviceDatabase, Cart>();

export const loadCart = async (database: DeviceDatabase): Promise<Cart> =>
  unsaved.get(database) ?? readCart(database);

async function save(database: DeviceDatabase, cart: Cart): Promise<LocalErrorCode | null> {
  unsaved.set(database, cart);
  try {
    await saveCart(database, cart);
  } catch (error) {
    return error instanceof LocalError ? error.code : 'storage_failed';
  }
  if (unsaved.get(database) === cart) unsaved.delete(database);
  return null;
}

/** บันทึกทุกครั้งที่บิลเปลี่ยนโดยไม่ให้การแตะรอ และลองใหม่เองจนสำเร็จ คืนสาเหตุถ้าครั้งล่าสุดบันทึกไม่ได้ */
export function useSavedCart(
  database: DeviceDatabase,
  cart: Cart,
  loaded: Cart,
): LocalErrorCode | null {
  const [problem, setProblem] = useState<LocalErrorCode | null>(null);
  const isFirst = useRef(true);
  useEffect(() => {
    const isAlreadySaved = isFirst.current && cart === loaded && !unsaved.has(database);
    isFirst.current = false;
    if (isAlreadySaved) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const result = await save(database, cart);
      // ผลของครั้งก่อนที่มาช้าไม่ทับผลของครั้งล่าสุด
      if (!isCurrent) return;
      setProblem(result);
      if (result) timer = setTimeout(run, RETRY_MS);
    };
    void run();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [database, cart, loaded]);
  return problem;
}
