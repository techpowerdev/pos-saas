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

/** เพิ่มทุกครั้งที่บิลบนจอถูกแทน การลองเก็บซ้ำที่เริ่มก่อนนั้นจึงรู้ว่าต้องเลิก */
const generations = new WeakMap<DeviceDatabase, number>();
const generationOf = (database: DeviceDatabase) => generations.get(database) ?? 0;
const replacing = new WeakMap<DeviceDatabase, Promise<unknown>>();

/** บันทึกแล้วไม่รู้ผล และอ่านในเครื่องเพื่อตรวจก็ไม่ได้ */
export class UncertainError extends Error {
  readonly code: LocalErrorCode;
  /** ตรวจในเครื่องอีกครั้งว่าบันทึกไปแล้วหรือยัง */
  readonly isDone: () => Promise<boolean>;

  constructor(code: LocalErrorCode, isDone: () => Promise<boolean>) {
    super(code);
    this.code = code;
    this.isDone = isDone;
  }
}

/** งานที่แทนบิลบนจอแต่ยังไม่รู้ผล ระหว่างนี้หยุดเก็บบิลซ้ำ แต่ไม่ทิ้งสำเนา เพราะงานอาจยังไม่สำเร็จ */
const inDoubt = new WeakMap<DeviceDatabase, UncertainError>();

function dropReplacedCart(database: DeviceDatabase): void {
  unsaved.delete(database);
  inDoubt.delete(database);
  generations.set(database, generationOf(database) + 1);
}

export async function loadCart(database: DeviceDatabase): Promise<Cart> {
  // ไปหน้าอื่นแล้วกลับมาระหว่างพักหรือปิดบิล ต้องไม่ได้บิลเดิมกลับมา
  await replacing.get(database)?.catch(() => {});
  const doubt = inDoubt.get(database);
  if (doubt) {
    if (await doubt.isDone()) dropReplacedCart(database);
    else inDoubt.delete(database);
  }
  return unsaved.get(database) ?? readCart(database);
}

/**
 * บิลที่ทำอยู่ตามที่บันทึกในเครื่องแล้วจริง ถ้ายังมีบิลที่เก็บไม่สำเร็จจะเก็บก่อน และล้มถ้าเก็บไม่ได้
 * งานที่ตรวจจากในเครื่องอย่างเดียว เช่น ปิดกะ จึงไม่มองข้ามบิลนั้น
 */
export async function settleCart(database: DeviceDatabase, isResumed: boolean): Promise<Cart> {
  if (!isResumed) forgetUnsavedCart(database);
  const cart = await loadCart(database);
  if (unsaved.get(database) === cart) {
    await saveCart(database, cart);
    if (unsaved.get(database) === cart) unsaved.delete(database);
  }
  return cart;
}

/**
 * ทำงานที่เอาบิลบนจอออกจากหน้าขาย เช่น พักหรือปิดบิล โดยหยุดการลองเก็บซ้ำของบิลนั้น
 * ถ้าไม่หยุด การลองซ้ำที่ค้างอยู่จะเขียนบิลที่พักหรือจ่ายแล้วกลับมาเป็นบิลที่ทำอยู่
 * ถ้างานล้มด้วย `UncertainError` จะหยุดต่อไปจนสั่งซ้ำแล้วรู้ผล
 */
export async function replaceCart<T>(database: DeviceDatabase, work: () => Promise<T>): Promise<T> {
  const settle = async () => {
    try {
      const result = await work();
      dropReplacedCart(database);
      return result;
    } catch (error) {
      if (error instanceof UncertainError) inDoubt.set(database, error);
      // แท็บอื่นขายแทนไม่ได้บอกว่าครั้งก่อนสำเร็จหรือไม่
      else if (!(error instanceof LocalError && error.code === 'tab_replaced')) {
        inDoubt.delete(database);
      }
      throw error;
    }
  };
  const working = settle();
  replacing.set(database, working);
  try {
    return await working;
  } finally {
    replacing.delete(database);
  }
}

/** ใช้เมื่อแท็บอื่นขายคั่นแล้ว บิลที่ค้างในแท็บนี้จึงเก่ากว่าในเครื่อง */
export function forgetUnsavedCart(database: DeviceDatabase): void {
  unsaved.delete(database);
  inDoubt.delete(database);
}

async function save(database: DeviceDatabase, cart: Cart): Promise<LocalErrorCode | null> {
  try {
    await saveCart(database, cart);
  } catch (error) {
    return error instanceof LocalError ? error.code : 'storage_failed';
  }
  if (unsaved.get(database) === cart) unsaved.delete(database);
  return null;
}

/** บันทึกทุกครั้งที่บิลเปลี่ยนโดยไม่ให้การแตะรอ และลองใหม่เองจนสำเร็จ คืนสาเหตุถ้าครั้งล่าสุดบันทึกไม่ได้ และหยุดเมื่อแท็บอื่นขายแทนแล้ว */
export function useSavedCart(
  database: DeviceDatabase,
  cart: Cart,
  loaded: Cart,
  onTabReplaced: () => void,
): LocalErrorCode | null {
  const [problem, setProblem] = useState<LocalErrorCode | null>(null);
  const isFirst = useRef(true);
  const tabReplaced = useRef(onTabReplaced);
  useEffect(() => {
    tabReplaced.current = onTabReplaced;
  });
  useEffect(() => {
    const isAlreadySaved = isFirst.current && cart === loaded && !unsaved.has(database);
    isFirst.current = false;
    if (isAlreadySaved) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const generation = generationOf(database);
    const run = async () => {
      if (generationOf(database) !== generation) return;
      if (replacing.has(database) || inDoubt.has(database)) {
        timer = setTimeout(run, RETRY_MS);
        return;
      }
      const result = await save(database, cart);
      // ผลของครั้งก่อนที่มาช้าไม่ทับผลของครั้งล่าสุด
      if (!isCurrent) return;
      if (result === 'tab_replaced') return tabReplaced.current();
      setProblem(result);
      if (result) timer = setTimeout(run, RETRY_MS);
    };
    unsaved.set(database, cart);
    void run();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [database, cart, loaded]);
  return problem;
}
