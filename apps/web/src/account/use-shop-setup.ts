import type { ShopSetup } from '@pos/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, messageOf } from './api.ts';

const ENDED_CODES = ['owner_required', 'device_revoked'];

/**
 * สถานะการตั้งค่าของร้านที่ยังไม่มีบิล `isNew` เป็น `null` ระหว่างรอคำตอบแรก
 * ร้านที่ขายแล้วหรือถามไม่สำเร็จถือว่าไม่ใช่ร้านใหม่ หน้าอื่นจึงเปิดได้ตามปกติ
 */
export function useShopSetup(online: boolean, tab: string, onEnded: () => void) {
  const [isNew, setIsNew] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<ShopSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** ลำดับของคำขอล่าสุด คำตอบของคำขอก่อนหน้านั้นไม่ใช้ */
  const latest = useRef(0);
  const ended = useRef(onEnded);
  useEffect(() => {
    ended.current = onEnded;
  });

  const isShown = tab === 'start';
  const load = useCallback(async () => {
    latest.current += 1;
    const number = latest.current;
    setSetup(null);
    setError(null);
    try {
      const loaded = await api.shopSetup();
      if (number !== latest.current) return;
      setSetup(loaded);
      setIsNew(!loaded.hasSold);
    } catch (caught) {
      if (number !== latest.current) return;
      setError(messageOf(caught));
      setIsNew((now) => now ?? false);
      // หน้าอื่นบอกหรือขอยืนยันตัวใหม่เอง
      const code = caught instanceof ApiError ? caught.code : '';
      if (isShown && ENDED_CODES.includes(code)) ended.current();
    }
  }, [isShown]);

  // ถามใหม่ทุกครั้งที่เปลี่ยนแท็บจนกว่าร้านจะมีบิล แท็บเริ่มต้นจึงหายไปเอง
  const isSettled = !online || (isNew === false && error === null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tab` คือเหตุที่ต้องถามใหม่
  useEffect(() => {
    if (!isSettled) void load();
  }, [tab, load]);
  useEffect(
    () => () => {
      latest.current += 1;
    },
    [],
  );
  return { isNew, setup, error, load };
}
