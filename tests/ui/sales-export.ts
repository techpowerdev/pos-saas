import type { SalesExport, SalesReport } from '@pos/core';

const line = (name: string, unitPriceSatang: number, qty = 1, modifiers: string[] = []) => ({
  name,
  modifiers,
  unitName: 'แก้ว',
  qtyMilli: qty * 1000,
  unitPriceSatang,
  discountSatang: 0,
  serviceChargeSatang: 0,
  netSatang: unitPriceSatang * qty,
});

/** ร้านสมมติที่ขาย 2 บิล คืน 1 ใบ และมีกะที่ปิดแล้วกับยังไม่ปิดอย่างละกะ */
export function salesExport(from = '2026-12-24', to = '2026-12-25'): SalesExport {
  const at = { registerName: 'หน้าร้าน', staffName: 'นิด' };
  const report: SalesReport = {
    from,
    to,
    readAt: '2026-12-25T14:42:00.000Z',
    billCount: 2,
    totalSatang: 27_000,
    netSatang: 20_500,
    refunds: {
      count: 1,
      totalSatang: 6500,
      methods: [{ method: 'cash', amountSatang: 6500 }],
    },
    serviceChargeSatang: 0,
    averageSatang: 13_500,
    grossProfitSatang: 12_000,
    uncosted: { productCount: 1, totalSatang: 5500 },
    days: [
      { date: '2026-12-24', billCount: 1, totalSatang: 13_000, refundSatang: 6500 },
      { date: '2026-12-25', billCount: 1, totalSatang: 14_000, refundSatang: 0 },
    ],
    hours: [],
    payments: [
      { method: 'cash', amountSatang: 17_000 },
      { method: 'promptpay', amountSatang: 10_000 },
    ],
    topProducts: [],
    registers: [
      {
        id: '00000000-0000-4000-9000-000000000050',
        name: 'หน้าร้าน',
        pendingOps: 2,
        lastSeenAt: '2026-12-25T14:30:00.000Z',
      },
    ],
    quarantined: { billCount: 1, totalSatang: 5000 },
  };
  const shift = {
    registerName: at.registerName,
    openedByName: at.staffName,
    isDeviceRevoked: false,
    billCount: 1,
    openingFloatSatang: 100_000,
  };
  return {
    shopName: 'ร้านสมมติ',
    timeZone: 'Asia/Bangkok',
    report,
    dayProfits: [
      { date: '2026-12-24', grossProfitSatang: 12_000 },
      { date: '2026-12-25', grossProfitSatang: null },
    ],
    bills: [
      {
        ...at,
        receiptNo: 'R01A-000001',
        businessDate: '2026-12-24',
        soldAt: '2026-12-24T03:05:00.000Z',
        shiftOpenedAt: '2026-12-24T00:00:00.000Z',
        grossSatang: 13_000,
        discountSatang: 0,
        serviceChargeSatang: 0,
        totalSatang: 13_000,
        vatSatang: null,
        payments: [{ method: 'cash', amountSatang: 13_000 }],
        lines: [line('ลาเต้เย็น', 6500, 2, ['หวานน้อย', 'เพิ่มช็อต'])],
      },
      {
        ...at,
        receiptNo: 'R01A-000002',
        businessDate: '2026-12-25',
        soldAt: '2026-12-25T03:05:00.000Z',
        shiftOpenedAt: '2026-12-25T00:02:00.000Z',
        grossSatang: 15_000,
        discountSatang: 1000,
        serviceChargeSatang: 0,
        totalSatang: 14_000,
        vatSatang: null,
        payments: [
          { method: 'cash', amountSatang: 4000 },
          { method: 'promptpay', amountSatang: 10_000 },
        ],
        lines: [
          line('=SUM(A1:A9)', 9500),
          { ...line('ชาไทย', 5500), discountSatang: 1000, netSatang: 4500 },
        ],
      },
    ],
    refunds: [
      {
        documentNo: 'V01A-000001',
        receiptNo: 'R01A-000001',
        businessDate: '2026-12-24',
        refundedAt: '2026-12-24T03:20:00.000Z',
        method: 'cash',
        reason: 'wrong_item',
        totalSatang: 6500,
        staffName: 'นิด',
        approverName: 'เจ้าของสมมติ',
        items: [{ name: 'ลาเต้เย็น', unitName: 'แก้ว', qtyMilli: 1000 }],
      },
    ],
    shifts: [
      {
        ...shift,
        id: '00000000-0000-4000-9000-000000000002',
        openedAt: '2026-12-25T00:02:00.000Z',
        totalSatang: 14_000,
        payments: [
          { method: 'promptpay', amountSatang: 10_000 },
          { method: 'cash', amountSatang: 4000 },
        ],
        cashSalesSatang: 4000,
        cashRefundsSatang: 0,
        payInSatang: 0,
        payOutSatang: 0,
        serverExpectedSatang: 104_000,
        closing: null,
      },
      {
        ...shift,
        id: '00000000-0000-4000-9000-000000000001',
        openedAt: '2026-12-24T00:00:00.000Z',
        totalSatang: 13_000,
        payments: [{ method: 'cash', amountSatang: 13_000 }],
        cashSalesSatang: 13_000,
        cashRefundsSatang: 6500,
        payInSatang: 0,
        payOutSatang: 20_000,
        serverExpectedSatang: 86_500,
        closing: {
          closedAt: '2026-12-24T13:31:00.000Z',
          closedByName: 'ก้อย',
          countedSatang: 90_000,
          expectedSatang: 91_500,
          reason: 'wrong_change',
          countTimes: 1,
          firstDifferenceSatang: -1500,
        },
      },
    ],
    movements: [
      {
        ...at,
        at: '2026-12-24T04:20:00.000Z',
        kind: 'pay_out',
        amountSatang: 20_000,
        reason: 'other',
        note: 'ค่าส่งของ',
      },
    ],
  };
}
