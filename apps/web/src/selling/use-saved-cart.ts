import { useEffect, useRef, useState } from 'react';
import {
  type CartLine,
  type DeviceDatabase,
  LocalError,
  type LocalErrorCode,
  readCart,
  saveCart,
} from '../sync/index.ts';

type Lines = readonly CartLine[];

const RETRY_MS = 10_000;

/** บิลที่ยังบันทึกไม่สำเร็จ อยู่นอกหน้าขาย จึงไม่หายเมื่อไปหน้าอื่นแล้วกลับมา */
const unsaved = new WeakMap<DeviceDatabase, Lines>();

export const loadCart = async (database: DeviceDatabase): Promise<Lines> =>
  unsaved.get(database) ?? readCart(database);

/** ใช้เมื่อแท็บอื่นขายคั่นแล้ว บิลที่ค้างในแท็บนี้จึงเก่ากว่าในเครื่อง */
export const forgetUnsavedCart = (database: DeviceDatabase) => void unsaved.delete(database);

async function save(database: DeviceDatabase, lines: Lines): Promise<LocalErrorCode | null> {
  unsaved.set(database, lines);
  try {
    await saveCart(database, lines);
  } catch (error) {
    return error instanceof LocalError ? error.code : 'storage_failed';
  }
  if (unsaved.get(database) === lines) unsaved.delete(database);
  return null;
}

/** บันทึกทุกครั้งที่บิลเปลี่ยนโดยไม่ให้การแตะรอ และลองใหม่เองจนสำเร็จ คืนสาเหตุถ้าครั้งล่าสุดบันทึกไม่ได้ และหยุดเมื่อแท็บอื่นขายแทนแล้ว */
export function useSavedCart(
  database: DeviceDatabase,
  lines: Lines,
  loaded: Lines,
  onTabReplaced: () => void,
): LocalErrorCode | null {
  const [problem, setProblem] = useState<LocalErrorCode | null>(null);
  const isFirst = useRef(true);
  const tabReplaced = useRef(onTabReplaced);
  useEffect(() => {
    tabReplaced.current = onTabReplaced;
  });
  useEffect(() => {
    const isAlreadySaved = isFirst.current && lines === loaded && !unsaved.has(database);
    isFirst.current = false;
    if (isAlreadySaved) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const result = await save(database, lines);
      // ผลของครั้งก่อนที่มาช้าไม่ทับผลของครั้งล่าสุด
      if (!isCurrent) return;
      if (result === 'tab_replaced') return tabReplaced.current();
      setProblem(result);
      if (result) timer = setTimeout(run, RETRY_MS);
    };
    void run();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [database, lines, loaded]);
  return problem;
}
