import type { ShopTaxProfile } from '@pos/core';
import type { ShopTransaction } from '../platform/index.ts';

/** ข้อมูลผู้เสียภาษีที่พิมพ์บนเอกสาร และสถานะ VAT */
export type TaxDetails = Pick<ShopTaxProfile, 'vatRegistered' | 'legalName' | 'taxId' | 'address'>;
type FutureRow = TaxDetails & { effectiveFrom: string };

export type TaxStatus = {
  /** วันนี้ตามเวลาของร้าน แบบ YYYY-MM-DD */
  today: string;
  current: TaxDetails;
  /**
   * สถานะ VAT ที่จะเปลี่ยน `null` คือไม่มี
   * `savedAt` คือเวลาที่แก้ข้อมูลภาษีครั้งล่าสุด เครื่องที่ไม่ได้ต่อเน็ตหลังจากนี้อาจถือวันเก่า
   */
  scheduled: (FutureRow & { savedAt: string }) | null;
  /** แถวที่ชนะของทุกวันเริ่มใช้หลังวันนี้ รวมวันที่ยกเลิกไปแล้ว */
  future: FutureRow[];
};

/** แถวที่ใช้อยู่วันนี้และแถวหลังจากนี้ เลือกแบบเดียวกับ `findTaxProfile` ใน core */
export async function readTaxStatus(tx: ShopTransaction): Promise<TaxStatus> {
  const { rows } = await tx.query<TaxDetails & { today: string; from: string; saved: Date }>(
    `WITH shop AS (
       SELECT id, (clock_timestamp() AT TIME ZONE timezone)::date AS today FROM pos.shops)
     SELECT DISTINCT ON (greatest(t.effective_from, s.today))
       s.today::text AS today, greatest(t.effective_from, s.today)::text AS from,
       t.vat_registered AS "vatRegistered", t.legal_name AS "legalName", t.tax_id AS "taxId",
       t.address, max(t.created_at) OVER () AS saved
     FROM pos.shop_tax_profiles t JOIN shop s ON s.id = t.shop_id
     ORDER BY greatest(t.effective_from, s.today), t.effective_from DESC, t.created_at DESC,
       t.id DESC`,
  );
  const [first, ...later] = rows;
  if (!first || first.from !== first.today) throw new Error('ร้านไม่มีข้อมูลภาษี');
  const future = later.map(
    ({ from, vatRegistered, legalName, taxId, address }): FutureRow => ({
      ...{ vatRegistered, legalName, taxId, address },
      effectiveFrom: from,
    }),
  );
  const { today, saved, vatRegistered, legalName, taxId, address } = first;
  const scheduled = future.find((row) => row.vatRegistered !== vatRegistered);
  return {
    today,
    current: { vatRegistered, legalName, taxId, address },
    scheduled: scheduled ? { ...scheduled, savedAt: saved.toISOString() } : null,
    future,
  };
}

const isSame = (a: TaxDetails, b: TaxDetails) =>
  a.vatRegistered === b.vatRegistered &&
  a.legalName === b.legalName &&
  a.taxId === b.taxId &&
  a.address === b.address;

/**
 * ทำให้ตั้งแต่วันนี้เป็น `current` และตั้งแต่ `scheduled.effectiveFrom` เป็น `scheduled`
 * แถวเดิมแก้ไม่ได้ จึงเพิ่มแถวทับทุกวันเริ่มใช้ที่ค่าไม่ตรง (ADR C8-01) คืน false ถ้าไม่มีอะไรเปลี่ยน
 * ต้องล็อกแถวร้านก่อนอ่าน `before`
 */
export async function writeTaxStatus(
  tx: ShopTransaction,
  shopId: string,
  before: TaxStatus,
  next: { current: TaxDetails; scheduled: (TaxDetails & { effectiveFrom: string }) | null },
): Promise<boolean> {
  const known = new Map<string, TaxDetails>([
    [before.today, before.current],
    ...before.future.map((row): [string, TaxDetails] => [row.effectiveFrom, row]),
  ]);
  const dates = new Set(known.keys());
  if (next.scheduled) dates.add(next.scheduled.effectiveFrom);
  const rows = [...dates].sort().flatMap((date) => {
    const wanted =
      next.scheduled && date >= next.scheduled.effectiveFrom ? next.scheduled : next.current;
    const found = known.get(date);
    return found && isSame(found, wanted) ? [] : [{ date, ...wanted }];
  });
  if (rows.length === 0) return false;
  // now() คือเวลาก่อนรอล็อก และเครื่องเทียบเวลาแค่มิลลิวินาที แถวใหม่ต้องใหม่กว่าเดิมเสมอ
  await tx.query(
    `INSERT INTO pos.shop_tax_profiles
       (shop_id, id, effective_from, vat_registered, legal_name, tax_id, address, created_at)
     SELECT $1, uuidv7(), r.date, r.registered, r.name, r.tax_id, r.address,
       greatest(clock_timestamp(),
         (SELECT max(created_at) + interval '1 millisecond' FROM pos.shop_tax_profiles
          WHERE shop_id = $1))
     FROM unnest($2::date[], $3::boolean[], $4::text[], $5::text[], $6::text[])
       AS r (date, registered, name, tax_id, address)`,
    [
      shopId,
      rows.map(({ date }) => date),
      rows.map(({ vatRegistered }) => vatRegistered),
      rows.map(({ legalName }) => legalName),
      rows.map(({ taxId }) => taxId),
      rows.map(({ address }) => address),
    ],
  );
  return true;
}
