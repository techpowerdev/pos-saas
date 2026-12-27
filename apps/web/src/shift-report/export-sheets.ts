import {
  cashDifference,
  formatBaht,
  formatQuantity,
  METHOD_NAMES,
  missingFromServer,
  type SalesExport,
} from '@pos/core';
import { CASH_KIND_NAMES, cashReasonText, refundReasonText } from '../sync/index.ts';
import { shiftReasonText } from './reason-names.ts';
import { type Cell, dateValue, type Sheet, timeValues } from './xlsx-writer.ts';

type Method = keyof typeof METHOD_NAMES;
const METHODS = Object.keys(METHOD_NAMES) as Method[];
type MethodAmount = { method: Method; amountSatang: number };

type Column<Row> = { title: string; width: number; isAmount?: boolean; cell: (row: Row) => Cell };

const text = (value: string | null): Cell => (value ? ['text', value] : null);
const count = (value: number): Cell => ['count', value];
const quantity = (milli: number): Cell => ['quantity', milli / 1000];
/** `null` เป็นช่องว่าง ไม่ใช่ 0 */
const baht = (satang: number | null): Cell => (satang === null ? null : ['baht', satang / 100]);
const date = (value: string): Cell => ['date', dateValue(value)];

const textColumn = <Row>(
  title: string,
  value: (row: Row) => string | null,
  width = 14,
): Column<Row> => ({ title, width, cell: (row) => text(value(row)) });
const amountColumn = <Row>(
  title: string,
  satang: (row: Row) => number | null,
  width = 14,
): Column<Row> => ({ title, width, isAmount: true, cell: (row) => baht(satang(row)) });
const dateColumn = <Row>(title: string, value: (row: Row) => string): Column<Row> => ({
  title,
  width: 13,
  cell: (row) => date(value(row)),
});
const methodColumns = <Row>(amounts: (row: Row) => readonly MethodAmount[]): Column<Row>[] =>
  METHODS.map((method) =>
    amountColumn(METHOD_NAMES[method], (row) => {
      const found = amounts(row).filter((amount) => amount.method === method);
      return found.length === 0 ? null : found.reduce((sum, row) => sum + row.amountSatang, 0);
    }),
  );

const table = <Row>(
  name: string,
  columns: readonly Column<Row>[],
  rows: () => Iterable<Row>,
): Sheet => ({
  name,
  widths: columns.map(({ width }) => width),
  hasHeader: true,
  rows: {
    *[Symbol.iterator]() {
      yield columns.map(
        ({ title, isAmount }): Cell => [isAmount ? 'amountHeader' : 'header', title],
      );
      for (const row of rows()) yield columns.map(({ cell }) => cell(row));
    },
  },
});

/** แผ่นงานทั้งหมดของไฟล์ส่งออก ลำดับและช่องตาม spec E1 */
export function exportSheets(data: SalesExport): Sheet[] {
  const toValue = timeValues(data.timeZone);
  const timeColumn = <Row>(
    title: string,
    value: (row: Row) => string | null,
    type: 'time' | 'dateTime' = 'dateTime',
  ): Column<Row> => ({
    title,
    width: type === 'time' ? 8 : 17,
    cell: (row) => {
      const iso = value(row);
      return iso ? [type, toValue(iso)] : null;
    },
  });
  type Bill = SalesExport['bills'][number];
  type Refund = SalesExport['refunds'][number];
  type Shift = SalesExport['shifts'][number];
  type Movement = SalesExport['movements'][number];
  const hasServiceCharge = data.report.serviceChargeSatang > 0;
  const hasVat = data.bills.some(({ vatSatang }) => vatSatang !== null);
  return [
    summarySheet(data, toValue),
    daySheet(data),
    table<Bill>(
      'บิล',
      [
        textColumn('เลขบิล', (bill) => bill.receiptNo),
        dateColumn('วันที่ขาย', (bill) => bill.businessDate),
        timeColumn('เวลา', (bill) => bill.soldAt, 'time'),
        textColumn('จุดคิดเงิน', (bill) => bill.registerName),
        textColumn('คนขาย', (bill) => bill.staffName),
        amountColumn('ก่อนลด', (bill) => bill.grossSatang),
        amountColumn('ส่วนลด', (bill) => bill.discountSatang),
        ...(hasServiceCharge
          ? [amountColumn<Bill>('ค่าบริการ', (bill) => bill.serviceChargeSatang)]
          : []),
        amountColumn('ยอดบิล', (bill) => bill.totalSatang),
        ...(hasVat ? [amountColumn<Bill>('VAT', (bill) => bill.vatSatang)] : []),
        ...methodColumns<Bill>((bill) => bill.payments),
        timeColumn('เปิดกะเมื่อ', (bill) => bill.shiftOpenedAt),
      ],
      () => data.bills,
    ),
    table<{ bill: Bill; line: Bill['lines'][number] }>(
      'รายการขาย',
      [
        textColumn('เลขบิล', ({ bill }) => bill.receiptNo),
        dateColumn('วันที่ขาย', ({ bill }) => bill.businessDate),
        textColumn('สินค้า', ({ line }) => line.name, 24),
        textColumn('ตัวเลือก', ({ line }) => line.modifiers.join(', '), 20),
        textColumn('หน่วย', ({ line }) => line.unitName, 9),
        { title: 'จำนวน', width: 9, isAmount: true, cell: ({ line }) => quantity(line.qtyMilli) },
        amountColumn('ราคาต่อหน่วย', ({ line }) => line.unitPriceSatang),
        amountColumn('ส่วนลด', ({ line }) => line.discountSatang),
        ...(hasServiceCharge
          ? [
              amountColumn<{ bill: Bill; line: Bill['lines'][number] }>(
                'ค่าบริการ',
                ({ line }) => line.serviceChargeSatang,
              ),
            ]
          : []),
        amountColumn('ยอดสุทธิ', ({ line }) => line.netSatang),
      ],
      function* () {
        for (const bill of data.bills) for (const line of bill.lines) yield { bill, line };
      },
    ),
    table<Refund>(
      'คืนเงิน',
      [
        textColumn('เลขใบคืน', (refund) => refund.documentNo),
        dateColumn('วันที่คืน', (refund) => refund.businessDate),
        timeColumn('เวลา', (refund) => refund.refundedAt, 'time'),
        textColumn('จากบิล', (refund) => refund.receiptNo),
        textColumn(
          'รายการ',
          (refund) =>
            refund.items
              .map((item) => `${item.name} ${formatQuantity(item.qtyMilli)} ${item.unitName}`)
              .join(', '),
          28,
        ),
        textColumn('วิธีคืน', (refund) => METHOD_NAMES[refund.method]),
        textColumn('เหตุผล', (refund) => refundReasonText(refund.reason), 16),
        amountColumn('ยอดคืน', (refund) => refund.totalSatang),
        textColumn('คนทำ', (refund) => refund.staffName),
        textColumn('ผู้อนุมัติ', (refund) => refund.approverName),
      ],
      () => data.refunds,
    ),
    table<Shift>(
      'กะ',
      [
        timeColumn('เปิด', (shift) => shift.openedAt),
        timeColumn('ปิด', ({ closing }) => closing?.closedAt ?? null),
        textColumn('จุดคิดเงิน', (shift) => shift.registerName),
        textColumn('คนเปิด', (shift) => shift.openedByName),
        textColumn('คนปิด', ({ closing }) => closing?.closedByName ?? null),
        amountColumn('เงินทอนตั้งต้น', (shift) => shift.openingFloatSatang),
        amountColumn('ขายเงินสด', (shift) => shift.cashSalesSatang),
        // ติดลบ เพื่อให้บวกทุกช่องแล้วได้ "ควรมี"
        amountColumn('คืนเงินสด', (shift) => -shift.cashRefundsSatang),
        amountColumn('เงินเข้า', (shift) => shift.payInSatang),
        amountColumn('เงินออก', (shift) => -shift.payOutSatang),
        amountColumn('ยังไม่อยู่บนเซิร์ฟเวอร์', missingFromServer, 21),
        amountColumn(
          'ควรมี',
          ({ closing, serverExpectedSatang }) => closing?.expectedSatang ?? serverExpectedSatang,
        ),
        amountColumn('นับได้', ({ closing }) => closing?.countedSatang ?? null),
        amountColumn('ขาดหรือเกิน', ({ closing }) => closing && cashDifference(closing)),
        textColumn('สถานะ', ({ closing }) => (closing ? 'ปิดแล้ว' : 'ยังไม่ปิด'), 11),
        textColumn('สาเหตุ', ({ closing }) => shiftReasonText(closing?.reason ?? null), 18),
      ],
      () => data.shifts,
    ),
    table<Movement>(
      'เงินเข้า-ออก',
      [
        timeColumn('เวลา', (movement) => movement.at),
        textColumn('จุดคิดเงิน', (movement) => movement.registerName),
        textColumn('ประเภท', (movement) => CASH_KIND_NAMES[movement.kind], 10),
        amountColumn('จำนวนเงิน', (movement) => movement.amountSatang),
        textColumn('เหตุผล', cashReasonText, 24),
        textColumn('คนทำ', (movement) => movement.staffName),
      ],
      () => data.movements,
    ),
  ];
}

function daySheet({ report, dayProfits, bills }: SalesExport): Sheet {
  const payments = new Map(report.days.map((day) => [day.date, [] as MethodAmount[]]));
  for (const bill of bills) payments.get(bill.businessDate)?.push(...bill.payments);
  const serviceCharges = new Map<string, number>();
  for (const { businessDate, serviceChargeSatang } of bills) {
    serviceCharges.set(businessDate, (serviceCharges.get(businessDate) ?? 0) + serviceChargeSatang);
  }
  const profits = new Map(dayProfits.map((day) => [day.date, day.grossProfitSatang]));
  type Day = SalesExport['report']['days'][number];
  return table<Day>(
    'รายวัน',
    [
      dateColumn('วันที่ขาย', (day) => day.date),
      { title: 'จำนวนบิล', width: 11, isAmount: true, cell: (day) => count(day.billCount) },
      amountColumn('ยอดขาย', (day) => day.totalSatang),
      ...(report.serviceChargeSatang > 0
        ? [amountColumn<Day>('รวมค่าบริการ', (day) => serviceCharges.get(day.date) ?? 0)]
        : []),
      amountColumn('คืนเงิน', (day) => -day.refundSatang),
      amountColumn('สุทธิ', (day) => day.totalSatang - day.refundSatang),
      amountColumn('กำไรขั้นต้น', (day) => profits.get(day.date) ?? null),
      ...methodColumns<Day>((day) => payments.get(day.date) ?? []),
    ],
    () => report.days,
  );
}

function summarySheet(data: SalesExport, toValue: (iso: string) => number): Sheet {
  const { report, shopName, timeZone } = data;
  const { quarantined, registers, refunds, uncosted, grossProfitSatang } = report;
  const dateText = (value: string) => value.split('-').reverse().join('/');
  const timeFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const lastSeen = (iso: string | null) =>
    iso ? `ติดต่อล่าสุด ${timeFormat.format(new Date(iso)).replace(',', '')}` : 'ยังไม่เคยติดต่อ';
  const rows: Cell[][] = [
    [['title', `รายงานยอดขาย ${shopName}`]],
    [text('ช่วงวันที่ขาย'), text(`${dateText(report.from)} ถึง ${dateText(report.to)}`)],
    [text('ข้อมูลถึง'), ['dateTime', toValue(report.readAt)]],
    [],
    [text('ยอดขายสุทธิ (บาท)'), baht(report.netSatang)],
    [text('ขายก่อนหักคืน'), baht(report.totalSatang)],
    ...(report.serviceChargeSatang > 0
      ? [[text('ในนี้เป็นค่าบริการ'), baht(report.serviceChargeSatang)]]
      : []),
    [text('คืนเงิน'), baht(-refunds.totalSatang)],
    [text('จำนวนบิล'), count(report.billCount)],
    [text('จำนวนใบคืน'), count(refunds.count)],
    [text('กำไรขั้นต้น'), grossProfitSatang === null ? text('ยังบอกไม่ได้') : baht(grossProfitSatang)],
  ];
  if (uncosted.productCount > 0) {
    const sold = `กำไรไม่รวมยอดขาย ${formatBaht(uncosted.totalSatang)} ของ ${uncosted.productCount} สินค้าที่ยังไม่ใส่ต้นทุนตอนขาย`;
    rows.push([null, text(sold)]);
  }
  rows.push([]);
  for (const { method, amountSatang } of report.payments) {
    rows.push([text(`รับ${METHOD_NAMES[method]}`), baht(amountSatang)]);
  }
  for (const { method, amountSatang } of refunds.methods) {
    rows.push([text(`คืนทาง${METHOD_NAMES[method]}`), baht(-amountSatang)]);
  }
  rows.push([]);
  if (quarantined.billCount > 0) {
    const held = `${quarantined.billCount} บิล ยอด ${formatBaht(quarantined.totalSatang)} ไม่อยู่ในไฟล์นี้`;
    rows.push([text('บิลที่ต้องตรวจ'), text(held)]);
  }
  for (const { name, pendingOps, lastSeenAt } of registers) {
    const waiting = pendingOps > 0 ? `ยอดอาจยังไม่ครบ มีรายการรอส่ง ${pendingOps} รายการ ` : '';
    rows.push([text(name), text(`${waiting}${lastSeen(lastSeenAt)}`)]);
  }
  rows.push(
    [],
    [text('หมายเหตุ'), text('ยอดเป็นบาทและรวม VAT ไฟล์นี้ไม่ใช่รายงานภาษีขาย')],
    [null, text('กะอยู่ในวันที่เปิด ยอดของกะที่ข้ามวันจึงอาจไม่เท่ายอดขายของวันนั้น')],
  );
  return { name: 'สรุป', widths: [24, 64], hasHeader: false, rows };
}
