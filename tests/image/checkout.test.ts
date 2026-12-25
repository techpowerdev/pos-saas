import { randomUUID } from 'node:crypto';
import {
  calculateBill,
  type Discount,
  findVatRate,
  type PaymentAmount,
  type PullResponse,
  receivePayment,
} from '@pos/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { CartLine, CartPayment } from '../../apps/web/src/sync/database.ts';
import { buildOrder } from '../../apps/web/src/sync/order.ts';
import { createHelpers, startApp } from './account-client.ts';
import { addProduct, admin, createTills, now, saleCounts, sendOne, type Till } from './till.ts';

/** บิลที่แอปสร้างเองจากข้อมูลที่ดึงจากเซิร์ฟเวอร์ ไม่ใช่บิลที่ชุดทดสอบเขียนขึ้น */
const running = startApp();
const { openTill } = createTills(createHelpers(running));
afterAll(running.close);

type Bill = {
  lines: (keyof typeof goods)[];
  lineDiscount?: Discount;
  discount?: Discount;
  paid: [PaymentAmount['method'], number][];
};
const goods = {
  latte: {
    sellBy: 'piece',
    unitName: 'แก้ว',
    taxCategory: 'vat',
    unitPriceSatang: 6500,
    modifiers: [{ id: randomUUID(), name: 'ไข่มุก', priceSatang: 1000 }],
    modifiersSatang: 1000,
    qtyMilli: 2000,
    trackStock: false,
  },
  onion: {
    sellBy: 'weight',
    unitName: 'กก.',
    taxCategory: 'exempt',
    unitPriceSatang: 8000,
    modifiersSatang: 0,
    qtyMilli: 855,
    trackStock: true,
  },
} as const;

async function registerVat(shopId: string): Promise<void> {
  await admin(`UPDATE pos.shop_tax_profiles SET effective_from = '2026-01-01' WHERE shop_id = $1`, [
    shopId,
  ]);
  await admin(
    `INSERT INTO pos.shop_tax_profiles
       (shop_id, id, effective_from, vat_registered, legal_name, tax_id, address)
     VALUES ($1, $2, '2026-10-01', true, 'บริษัท สมมติ จำกัด', '0000000000000', 'ที่อยู่สมมติ')`,
    [shopId, randomUUID()],
  );
}

describe.each([false, true])('บิลจากหน้ารับเงิน (จด VAT: %s)', (isRegistered) => {
  let till: Till;
  let pulled: PullResponse;
  let products: Record<keyof typeof goods, string>;
  beforeEach(async () => {
    till = await openTill();
    if (isRegistered) await registerVat(till.shopId);
    products = { latte: till.productId, onion: await addProduct(till.shopId) };
    pulled = (await till.client.get('/v1/sync/pull?from=0')).body as PullResponse;
  });

  function build(bill: Bill, docNo: number) {
    const [shop] = pulled.shops;
    const series = pulled.context.docSeries.find(({ docType }) => docType === 'receipt');
    if (!shop || !series) throw new Error('เซิร์ฟเวอร์ไม่ส่งข้อมูลร้าน');
    const soldAt = now();
    const lines = bill.lines.map(
      (name, id): CartLine => ({
        id,
        productId: products[name],
        name,
        ...goods[name],
        ...(bill.lineDiscount && { discount: bill.lineDiscount }),
      }),
    );
    const { taxProfiles, context } = pulled;
    const { totalSatang } = calculateBill({
      lines,
      ...(bill.discount && { discount: bill.discount }),
      vatRateBp: findVatRate({
        soldAt: new Date(soldAt),
        timeZone: shop.timezone,
        taxProfiles,
        vatRates: context.vatRates,
      }),
    });
    const payments: CartPayment[] = [];
    for (const [method, offeredSatang] of bill.paid) {
      const payment = receivePayment({ totalSatang, payments, method, offeredSatang });
      if (!payment) throw new Error(`รับ ${method} ไม่ได้`);
      payments.push({ ...payment, paidAt: soldAt });
    }
    return buildOrder(
      {
        opId: randomUUID(),
        orderId: randomUUID(),
        documentId: randomUUID(),
        soldAt,
        staffId: till.staffId,
        cart: { lines, channel: 'dine_in', discount: bill.discount ?? null, approval: null },
        payments,
        totalSatang,
        discountApprovedBy: bill.discount ? till.staffId : null,
      },
      {
        shop,
        taxProfiles,
        vatRates: context.vatRates,
        shiftId: till.shiftId,
        queueNo: String(docNo),
        document: { seriesId: series.id, docType: 'receipt', prefix: series.prefix, docNo },
        tracksStock: () => false,
      },
    );
  }

  it('เซิร์ฟเวอร์รับทุกแบบโดยไม่กัก', async () => {
    const bills: Bill[] = [
      { lines: ['latte'], paid: [['cash', 15_000]] },
      { lines: ['onion'], paid: [['transfer', 6840]] },
      { lines: ['latte', 'onion'], paid: [['card', 21_840]] },
      {
        lines: ['onion'],
        paid: [
          ['cash', 2000],
          ['promptpay', 4840],
        ],
      },
      {
        lines: ['latte', 'onion'],
        lineDiscount: { type: 'amount', satang: 1050 },
        discount: { type: 'percent', bp: 1500 },
        paid: [
          ['transfer', 5000],
          ['transfer', 5000],
          ['card', 2500],
          ['cash', 100_000],
        ],
      },
      { lines: ['latte'], discount: { type: 'percent', bp: 10_000 }, paid: [] },
    ];
    for (const [index, bill] of bills.entries()) {
      const payload = build(bill, index + 1);
      expect(payload.vatRateBp).toBe(isRegistered ? 700 : null);
      const operation = {
        opId: randomUUID(),
        seq: till.nextSeq(),
        type: 'order.create' as const,
        entityId: randomUUID(),
        occurredAt: payload.soldAt,
        payload,
      };
      expect(await sendOne(till, operation), `บิลที่ ${index + 1}`).toMatchObject({
        status: 'applied',
      });
    }
    // บิล รายการ การรับเงิน เอกสาร และสต๊อกที่ตัดเฉพาะของที่ตัดสต๊อก
    expect(await saleCounts(till.shopId)).toEqual([6, 8, 9, 6, 4]);
  });
});
