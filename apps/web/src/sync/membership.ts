import { businessDate, type Entitlement, type MembershipState, membershipState } from '@pos/core';
import { readRecord } from './contact.ts';
import type { DeviceDatabase } from './database.ts';
import { withLocalErrors } from './local-error.ts';
import { serverMs } from './offline-days.ts';

/** ค่าสมาชิกที่เครื่องนี้รู้ อาจยังไม่รวมการต่ออายุล่าสุดถ้าไม่ได้ต่อเน็ต */
export type DeviceMembership = Entitlement & MembershipState & { plan: string };

/** `null` คือไม่จำกัด หรืออ่านไม่ออก ข้อมูลที่ขาดต้องไม่ทำให้ร้านขายไม่ได้ */
export function readMembership(database: DeviceDatabase): Promise<DeviceMembership | null> {
  return withLocalErrors(() =>
    database.transaction('r', database.state, database.shops, async () => {
      await database.requireDevice();
      const context = await database.readState('context');
      const shop = await database.shops.toCollection().first();
      if (!context?.entitlement || !shop) return null;
      const now = Date.now();
      const time = serverMs(await readRecord(database, now), now);
      try {
        const today = businessDate({
          at: new Date(time ?? context.serverTime),
          timeZone: shop.timezone,
          dayCutover: shop.dayCutover,
        });
        return { ...context.entitlement, ...membershipState(context.entitlement, today) };
      } catch {
        return null;
      }
    }),
  );
}
