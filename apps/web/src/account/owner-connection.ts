import { useEffect, useMemo, useRef } from 'react';
import type { OwnerConnection } from '../sync/index.ts';
import { ApiError, api, messageOf } from './api.ts';

/** ทางไปเซิร์ฟเวอร์สำหรับหน้าของกลุ่มอื่น ถ้าสิทธิ์เจ้าของหมดอายุให้หน้าหลักพากลับไปเข้าใช้ใหม่ */
export function useOwnerConnection(onEnded: () => void): OwnerConnection {
  const ended = useRef(onEnded);
  useEffect(() => {
    ended.current = onEnded;
  });
  return useMemo(
    () => ({
      messageOf,
      request: async (...args) => {
        try {
          return await api.request(...args);
        } catch (error) {
          const code = error instanceof ApiError ? error.code : null;
          if (code === 'owner_required' || code === 'device_revoked') ended.current();
          throw error;
        }
      },
    }),
    [],
  );
}
