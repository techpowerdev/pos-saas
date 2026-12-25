import { readSyncStatus, type SyncStatus } from './contact.ts';
import type { DeviceDatabase } from './database.ts';
import { type DeviceMembership, readMembership } from './membership.ts';
import { useTimedRead } from './use-timed-read.ts';

/** สถานะการส่ง `null` คือยังอ่านไม่เสร็จหรืออ่านไม่ได้ */
export const useSyncStatus = (database: DeviceDatabase | null): SyncStatus | null =>
  useTimedRead(database, readSyncStatus);

/** ค่าสมาชิกที่เครื่องนี้รู้ `null` คือไม่จำกัดหรือยังไม่รู้ จึงต้องไม่ขวางการขาย */
export const useMembership = (database: DeviceDatabase | null): DeviceMembership | null =>
  useTimedRead(database, readMembership);
