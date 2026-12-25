import {
  cancelVatChangeSchema,
  type ShopTaxProfile,
  updateTaxProfileSchema,
  updateVatDetailsSchema,
  vatChangeSchema,
} from '@pos/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { audit } from './audit.ts';
import { ownerOf } from './identity.ts';
import { readTaxStatus, type TaxDetails, type TaxStatus, writeTaxStatus } from './tax-status.ts';
import { parse } from './validate.ts';

const MAX_DAYS_AHEAD = 365;

function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}
/** เริ่มวันนี้ไม่ได้ เพราะบิลที่ปิดไปแล้วแก้ไม่ได้ (ADR C8-01) */
const dateRange = (today: string) => ({
  firstDate: addDays(today, 1),
  lastDate: addDays(today, MAX_DAYS_AHEAD),
});

const describeStatus = ({ today, current, scheduled }: TaxStatus): ShopTaxProfile => ({
  ...current,
  scheduled,
  ...dateRange(today),
});

/** ประวัติลบไม่ได้ และเลขอาจเป็นเลขบัตรประชาชน จึงเก็บแค่ 4 ตัวท้าย */
const taxIdEnd = (taxId: string | null) => ({ tax_id_end: taxId?.slice(-4) ?? null });
const scheduleDetails = (scheduled: TaxStatus['scheduled']) =>
  scheduled
    ? {
        vat_registered: scheduled.vatRegistered,
        effective_from: scheduled.effectiveFrom,
        ...taxIdEnd(scheduled.taxId),
      }
    : {};

/** เฉพาะช่องที่เปลี่ยน ที่อยู่อาจเป็นบ้านของเจ้าของ จึงบอกแค่ว่าเปลี่ยน */
const changedDetails = (from: TaxDetails, to: TaxDetails) => ({
  ...(from.legalName !== to.legalName && { legal_name: to.legalName }),
  ...(from.taxId !== to.taxId && taxIdEnd(to.taxId)),
  ...(from.address !== to.address && { address_changed: true }),
});

/** FOR UPDATE ชนกับงานอื่นที่เขียนประวัติ ซึ่งล็อกแถวร้านผ่าน foreign key แล้วรอกันเองได้ */
async function lockTaxStatus(tx: ShopTransaction, shopId: string): Promise<TaxStatus> {
  await tx.query('SELECT 1 FROM pos.shops WHERE id = $1 FOR NO KEY UPDATE', [shopId]);
  return readTaxStatus(tx);
}

const alreadyStarted = () =>
  new AppError(409, 'vat_change_started', 'สถานะ VAT ของร้านเปลี่ยนไปแล้ว กรุณาตรวจข้อมูลล่าสุด');

export function registerTaxProfile(app: FastifyInstance, { database }: AccountDeps): void {
  const auditShop = (
    tx: ShopTransaction,
    request: FastifyRequest,
    entry: { action: string; before: object; after: object },
  ) => {
    const { shopId, staffId } = ownerOf(request);
    const deviceId = request.identity.device?.deviceId;
    return audit(tx, { shopId, staffId, deviceId, entity: 'shop', entityId: shopId, ...entry });
  };

  app.get('/v1/shop/tax-profile', { config: { access: 'owner' } }, (request) =>
    database.withShop(ownerOf(request).shopId, async (tx) =>
      describeStatus(await readTaxStatus(tx)),
    ),
  );

  // มีผลกับใบเสร็จทุกใบถัดไป PIN อย่างเดียวจึงไม่พอ
  app.put('/v1/shop/tax-profile', { config: { access: 'owner-otp' } }, (request) => {
    const { taxId } = parse(updateTaxProfileSchema, request.body);
    const { shopId } = ownerOf(request);
    return database.withShop(shopId, async (tx): Promise<ShopTaxProfile> => {
      const before = await lockTaxStatus(tx, shopId);
      const { current, scheduled } = before;
      if (current.vatRegistered) {
        throw new AppError(409, 'vat_registered', 'ร้านที่จด VAT แก้เลขจากหน้านี้ไม่ได้');
      }
      if (await writeTaxStatus(tx, shopId, before, { current: { ...current, taxId }, scheduled })) {
        await auditShop(tx, request, {
          action: 'shop.update_tax_id',
          before: taxIdEnd(current.taxId),
          after: taxIdEnd(taxId),
        });
      }
      return describeStatus(await readTaxStatus(tx));
    });
  });

  // เริ่มใช้ทันทีได้ เพราะสถานะ VAT ไม่เปลี่ยน บิลที่อ้างแถวเดิมจึงไม่ถูกกัก
  app.patch('/v1/shop/vat-details', { config: { access: 'owner-otp' } }, (request) => {
    const { legalName, taxId, address } = parse(updateVatDetailsSchema, request.body);
    const { shopId } = ownerOf(request);
    return database.withShop(shopId, async (tx): Promise<ShopTaxProfile> => {
      const before = await lockTaxStatus(tx, shopId);
      if (!before.current.vatRegistered) {
        throw new AppError(409, 'vat_not_registered', 'ร้านไม่ได้จด VAT แล้ว กรุณาตรวจข้อมูลล่าสุด');
      }
      const current: TaxDetails = {
        vatRegistered: true,
        legalName: legalName ?? before.current.legalName,
        taxId: taxId ?? before.current.taxId,
        address: address ?? before.current.address,
      };
      // เลขยังอยู่บนใบเสร็จหลังเลิกจด จึงต้องเป็นเลขที่แก้แล้ว
      const scheduled = before.scheduled && { ...before.scheduled, taxId: current.taxId };
      if (await writeTaxStatus(tx, shopId, before, { current, scheduled })) {
        await auditShop(tx, request, {
          action: 'shop.update_vat_details',
          before: changedDetails(current, before.current),
          after: changedDetails(before.current, current),
        });
      }
      return describeStatus(await readTaxStatus(tx));
    });
  });

  app.put('/v1/shop/vat-change', { config: { access: 'owner-otp' } }, (request) => {
    const { effectiveFrom, vat } = parse(vatChangeSchema, request.body);
    const { shopId } = ownerOf(request);
    return database.withShop(shopId, async (tx): Promise<ShopTaxProfile> => {
      const before = await lockTaxStatus(tx, shopId);
      const { current, today } = before;
      if (current.vatRegistered === vat.registered) throw alreadyStarted();
      const { firstDate, lastDate } = dateRange(today);
      if (effectiveFrom < firstDate || effectiveFrom > lastDate) {
        throw new AppError(409, 'vat_date_out_of_range', 'เลือกวันตั้งแต่พรุ่งนี้ ไม่เกิน 1 ปี');
      }
      const details = vat.registered
        ? { legalName: vat.legalName, taxId: vat.taxId, address: vat.address }
        : { legalName: null, taxId: current.taxId, address: null };
      const scheduled = { effectiveFrom, vatRegistered: vat.registered, ...details };
      const isChanged = await writeTaxStatus(tx, shopId, before, { current, scheduled });
      const after = await readTaxStatus(tx);
      if (isChanged) {
        await auditShop(tx, request, {
          action: 'shop.schedule_vat',
          before: scheduleDetails(before.scheduled),
          after: scheduleDetails(after.scheduled),
        });
      }
      return describeStatus(after);
    });
  });

  // บอกวันมาด้วย คำขอที่มาถึงหลังเริ่มใช้แล้วจึงไม่ถูกตอบว่ายกเลิกสำเร็จ
  app.post('/v1/shop/vat-change/cancel', { config: { access: 'owner-otp' } }, (request) => {
    const { effectiveFrom } = parse(cancelVatChangeSchema, request.body);
    const { shopId } = ownerOf(request);
    return database.withShop(shopId, async (tx): Promise<ShopTaxProfile> => {
      const before = await lockTaxStatus(tx, shopId);
      if (effectiveFrom <= before.today) throw alreadyStarted();
      if (!before.scheduled) return describeStatus(before);
      await writeTaxStatus(tx, shopId, before, { current: before.current, scheduled: null });
      await auditShop(tx, request, {
        action: 'shop.cancel_vat_change',
        before: scheduleDetails(before.scheduled),
        after: {},
      });
      return describeStatus(await readTaxStatus(tx));
    });
  });
}
