import { salesExportSchema } from '@pos/core';
import readSheets from 'read-excel-file/universal-single-thread';
import { expect, it } from 'vitest';
import { createExportFile } from '../../apps/web/src/shift-report/export-file.ts';
import { salesExport } from './sales-export.ts';

async function read(data = salesExport()) {
  const file = await createExportFile(salesExportSchema.parse(data));
  const sheets = await readSheets((await file?.arrayBuffer()) as ArrayBuffer);
  const plain = (value: unknown) =>
    value instanceof Date ? value.toISOString().slice(0, 16).replace('T00:00', '') : value;
  return {
    name: file?.name,
    order: sheets.map(({ sheet }) => sheet),
    rows: new Map(sheets.map(({ sheet, data }) => [sheet, data.map((r) => r.map(plain))])),
  };
}
/** ผลรวมของช่องที่หัวตารางชื่อนี้ เป็นสตางค์ */
function total(rows: unknown[][] | undefined, title: string) {
  const [header = [], ...body] = rows ?? [];
  const at = header.indexOf(title);
  expect(at, title).toBeGreaterThanOrEqual(0);
  return body.reduce((sum, row) => sum + Math.round(Number(row[at] ?? 0) * 100), 0);
}

it('มีเจ็ดแผ่นตาม spec และทุกช่องอ่านกลับได้', async () => {
  const { name, order, rows } = await read();
  expect(name).toBe('ยอดขาย-2026-12-24-ถึง-2026-12-25.xlsx');
  expect(order).toEqual(['สรุป', 'รายวัน', 'บิล', 'รายการขาย', 'คืนเงิน', 'กะ', 'เงินเข้า-ออก']);
  const methods = ['เงินสด', 'พร้อมเพย์', 'โอน', 'บัตร'];
  expect(rows.get('รายวัน')).toEqual([
    ['วันที่ขาย', 'จำนวนบิล', 'ยอดขาย', 'คืนเงิน', 'สุทธิ', 'กำไรขั้นต้น', ...methods],
    ['2026-12-24', 1, 130, -65, 65, 120, 130, null, null, null],
    ['2026-12-25', 1, 140, 0, 140, null, 40, 100, null, null],
  ]);
  expect(rows.get('บิล')).toEqual([
    [
      'เลขบิล',
      'วันที่ขาย',
      'เวลา',
      'จุดคิดเงิน',
      'คนขาย',
      'ก่อนลด',
      'ส่วนลด',
      'ยอดบิล',
      ...methods,
      'เปิดกะเมื่อ',
    ],
    [
      'R01A-000001',
      '2026-12-24',
      '2026-12-24T10:05',
      'หน้าร้าน',
      'นิด',
      130,
      0,
      130,
      130,
      null,
      null,
      null,
      '2026-12-24T07:00',
    ],
    [
      'R01A-000002',
      '2026-12-25',
      '2026-12-25T10:05',
      'หน้าร้าน',
      'นิด',
      150,
      10,
      140,
      40,
      100,
      null,
      null,
      '2026-12-25T07:02',
    ],
  ]);
  expect(rows.get('รายการขาย')?.slice(1)).toEqual([
    ['R01A-000001', '2026-12-24', 'ลาเต้เย็น', 'หวานน้อย, เพิ่มช็อต', 'แก้ว', 2, 65, 0, 130],
    ['R01A-000002', '2026-12-25', '=SUM(A1:A9)', null, 'แก้ว', 1, 95, 0, 95],
    ['R01A-000002', '2026-12-25', 'ชาไทย', null, 'แก้ว', 1, 55, 10, 45],
  ]);
  expect(rows.get('คืนเงิน')?.slice(1)).toEqual([
    [
      'V01A-000001',
      '2026-12-24',
      '2026-12-24T10:20',
      'R01A-000001',
      'ลาเต้เย็น 1 แก้ว',
      'เงินสด',
      'ทำผิดรายการ',
      65,
      'นิด',
      'เจ้าของสมมติ',
    ],
  ]);
  expect(rows.get('กะ')?.slice(1)).toEqual([
    [
      '2026-12-25T07:02',
      null,
      'หน้าร้าน',
      'นิด',
      null,
      1000,
      40,
      0,
      0,
      0,
      0,
      1040,
      null,
      null,
      'ยังไม่ปิด',
      null,
    ],
    [
      '2026-12-24T07:00',
      '2026-12-24T20:31',
      'หน้าร้าน',
      'นิด',
      'ก้อย',
      1000,
      130,
      -65,
      0,
      -200,
      50,
      915,
      900,
      -15,
      'ปิดแล้ว',
      'ทอนผิด',
    ],
  ]);
  expect(rows.get('เงินเข้า-ออก')?.slice(1)).toEqual([
    ['2026-12-24T11:20', 'หน้าร้าน', 'เงินออก', 200, 'อื่น ๆ (ค่าส่งของ)', 'นิด'],
  ]);
});

it('แผ่นสรุปมียอดเดียวกับหน้ารายงาน และเตือนเมื่อยอดอาจไม่ครบ', async () => {
  const { rows } = await read();
  const lines = (rows.get('สรุป') ?? []).map((row) => row.filter((value) => value !== null));
  expect(lines[0]).toEqual(['รายงานยอดขาย ร้านสมมติ']);
  for (const expected of [
    ['ช่วงวันที่ขาย', '24/12/2026 ถึง 25/12/2026'],
    ['ข้อมูลถึง', '2026-12-25T21:42'],
    ['ยอดขายสุทธิ (บาท)', 205],
    ['ขายก่อนหักคืน', 270],
    ['คืนเงิน', -65],
    ['จำนวนบิล', 2],
    ['กำไรขั้นต้น', 120],
    ['รับพร้อมเพย์', 100],
    ['คืนทางเงินสด', -65],
    ['บิลที่ต้องตรวจ', '1 บิล ยอด 50.00 ไม่อยู่ในไฟล์นี้'],
    ['หน้าร้าน', 'ยอดอาจยังไม่ครบ มีรายการรอส่ง 2 รายการ ติดต่อล่าสุด 25/12/2026 21:30'],
    ['หมายเหตุ', 'ยอดเป็นบาทและรวม VAT ไฟล์นี้ไม่ใช่รายงานภาษีขาย'],
  ]) {
    expect(lines).toContainEqual(expected);
  }
});

it('ยอดทุกแผ่นรวมแล้วเท่ากัน', async () => {
  const { rows } = await read();
  const { report } = salesExport();
  expect(total(rows.get('รายวัน'), 'ยอดขาย')).toBe(report.totalSatang);
  expect(total(rows.get('บิล'), 'ยอดบิล')).toBe(report.totalSatang);
  expect(total(rows.get('รายการขาย'), 'ยอดสุทธิ')).toBe(report.totalSatang);
  expect(total(rows.get('คืนเงิน'), 'ยอดคืน')).toBe(report.refunds.totalSatang);
});

it('มีช่อง VAT เมื่อมีบิลที่ขายตอนจด VAT และช่วงที่ว่างยังมีหัวตาราง', async () => {
  const data = salesExport();
  data.bills = data.bills.map((bill, index) => ({ ...bill, vatSatang: index === 0 ? 850 : null }));
  const { rows } = await read(data);
  expect(rows.get('บิล')?.[0]?.[8]).toBe('VAT');
  expect(
    rows
      .get('บิล')
      ?.slice(1)
      .map((row) => row[8]),
  ).toEqual([8.5, null]);

  const empty = await read({ ...data, bills: [], refunds: [], shifts: [], movements: [] });
  for (const name of ['บิล', 'รายการขาย', 'คืนเงิน', 'กะ', 'เงินเข้า-ออก']) {
    expect(empty.rows.get(name), name).toHaveLength(1);
  }
});

it('มีช่องค่าบริการเมื่อมีบิลที่คิด และก่อนลดหักส่วนลดบวกค่าบริการเท่ายอดบิลทุกแถว', async () => {
  const data = salesExport();
  data.report.serviceChargeSatang = 1000;
  data.bills = data.bills.map((bill, index) =>
    index === 0
      ? {
          ...bill,
          grossSatang: 12_000,
          serviceChargeSatang: 1000,
          lines: bill.lines.map((line) => ({ ...line, serviceChargeSatang: 1000 })),
        }
      : bill,
  );
  const { rows } = await read(data);
  for (const sheet of ['รายวัน', 'บิล', 'รายการขาย']) {
    const title = sheet === 'รายวัน' ? 'รวมค่าบริการ' : 'ค่าบริการ';
    expect(total(rows.get(sheet), title), sheet).toBe(1000);
  }
  expect(rows.get('สรุป')).toContainEqual(['ในนี้เป็นค่าบริการ', 10]);
  const [header = [], ...bills] = rows.get('บิล') ?? [];
  const cell = (row: (typeof bills)[number], title: string) => Number(row[header.indexOf(title)]);
  for (const row of bills) {
    expect(cell(row, 'ก่อนลด') - cell(row, 'ส่วนลด') + cell(row, 'ค่าบริการ')).toBe(cell(row, 'ยอดบิล'));
  }
});
