import { useEffect, useState, useSyncExternalStore } from 'react';
import { SyncStatus } from '../platform/index.ts';
import { findAttention } from './attention.ts';
import type { DeviceDatabase } from './database.ts';
import { type StorageStatus, storageStatus } from './device.ts';
import { saleTime } from './sale-clock.ts';
import { SyncPanel } from './sync-panel.tsx';
import { useSyncStatus } from './use-sync-status.ts';

const STORAGE_REFRESH_MS = 60_000;

function watchConnection(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}
/** เบราว์เซอร์บอกว่าไม่มีเน็ต ค่า false ยังไม่แน่ว่าใช้เน็ตได้ */
export const useOffline = () => useSyncExternalStore(watchConnection, () => !navigator.onLine);

function useStorageStatus(): StorageStatus | null {
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  useEffect(() => {
    let isCurrent = true;
    const read = async () => {
      const latest = await storageStatus().catch(() => null);
      if (isCurrent) setStorage(latest);
    };
    void read();
    const timer = setInterval(read, STORAGE_REFRESH_MS);
    return () => {
      isCurrent = false;
      clearInterval(timer);
    };
  }, []);
  return storage;
}

/** ป้ายรอส่งของเครื่องนี้ กดแล้วเห็นรายละเอียดและคำเตือน */
export function SyncPill({ database }: { database: DeviceDatabase }) {
  const status = useSyncStatus(database);
  const storage = useStorageStatus();
  const isOffline = useOffline();
  const [isOpen, setIsOpen] = useState(false);
  if (!status) return null;
  const attention = findAttention(status, storage, saleTime());
  return (
    <>
      <SyncStatus
        isOffline={isOffline}
        waiting={status.pending + status.previous.waiting}
        resending={status.resending}
        needsAttention={attention.length > 0}
        onClick={() => setIsOpen(true)}
      />
      {isOpen && (
        <SyncPanel
          database={database}
          status={status}
          attention={attention}
          isPersisted={storage?.persisted ?? true}
          onClose={() => setIsOpen(false)}
        />
      )}
    </>
  );
}
