import { crc32, inflateRawSync } from 'node:zlib';
import readSheets from 'read-excel-file/universal-single-thread';
import { describe, expect, it } from 'vitest';
import { type Cell, dateValue, type Sheet, timeValues, writeXlsx } from './xlsx-writer.ts';

const sheet = (rows: Iterable<Cell[]>): Sheet => ({
  name: 'แผ่น & "หนึ่ง"',
  widths: [10],
  hasHeader: false,
  rows,
});
async function roundTrip(rows: Cell[][]) {
  const file = await writeXlsx([sheet(rows)]);
  return readSheets((await file?.arrayBuffer()) as ArrayBuffer);
}

describe('writeXlsx', () => {
  it('อ่านกลับได้ค่าเดิม และข้อความที่เหมือนสูตรหรือตัวเลขยังเป็นข้อความ', async () => {
    const [read] = await roundTrip([
      [['text', '=1+1'], null, ['text', '000123']],
      [
        ['baht', 1234.5],
        ['count', 0],
        ['quantity', -1.25],
      ],
      [['text', '<b> & "คำ"\nบรรทัดสอง']],
    ]);
    expect(read?.sheet).toBe('แผ่น & "หนึ่ง"');
    expect(read?.data).toEqual([
      ['=1+1', null, '000123'],
      [1234.5, 0, -1.25],
      ['<b> & "คำ"\nบรรทัดสอง', null, null],
    ]);
  });

  it('ตัดอักขระที่ Excel เปิดไม่ได้ แต่เก็บอีโมจิ และข้อความยาวไม่เกินที่ Excel รับ', async () => {
    const [read] = await roundTrip([
      [['text', 'ก\u0000\u000bข\ufffe\ud800ค🧋']],
      [['text', `${'ก'.repeat(32_766)}🧋`]],
    ]);
    expect(read?.data[0]?.[0]).toBe('กขค🧋');
    expect(read?.data[1]?.[0]).toBe('ก'.repeat(32_766));
  });

  it('แปลงวันที่และเวลาตามเขตเวลาของร้าน รวมเขตที่เปลี่ยนเวลาตามฤดู', async () => {
    const bangkok = timeValues('Asia/Bangkok');
    const newYork = timeValues('America/New_York');
    const [read] = await roundTrip([
      [
        ['date', dateValue('2026-12-25')],
        ['dateTime', bangkok('2026-12-24T17:30:00.000Z')],
        ['dateTime', newYork('2026-07-01T12:00:00.000Z')],
        ['dateTime', newYork('2026-12-01T12:00:00.000Z')],
      ],
    ]);
    expect(read?.data[0]?.map((value) => (value as unknown as Date).toISOString())).toEqual([
      '2026-12-25T00:00:00.000Z',
      '2026-12-25T00:30:00.000Z',
      '2026-07-01T08:00:00.000Z',
      '2026-12-01T07:00:00.000Z',
    ]);
  });

  it('บอกขนาดและ CRC ไว้หน้าไฟล์ย่อยทุกไฟล์ เพราะ LibreOffice เปิดแบบที่บอกไว้ท้ายไม่ได้', async () => {
    const file = await writeXlsx([sheet([[['text', 'ก'.repeat(5000)]]])]);
    const zip = Buffer.from((await file?.arrayBuffer()) as ArrayBuffer);
    const fileCount = zip.readUInt16LE(zip.length - 12);
    let at = 0;
    for (let index = 0; index < fileCount; index += 1) {
      expect(zip.readUInt32LE(at)).toBe(0x04034b50);
      expect(zip.readUInt16LE(at + 6)).toBe(0);
      const start = at + 30 + zip.readUInt16LE(at + 26);
      const end = start + zip.readUInt32LE(at + 18);
      const content = inflateRawSync(zip.subarray(start, end));
      expect(content).toHaveLength(zip.readUInt32LE(at + 22));
      expect(crc32(content)).toBe(zip.readUInt32LE(at + 14));
      at = end;
    }
    expect(fileCount).toBe(6);
    expect(zip.readUInt32LE(zip.length - 6)).toBe(at);
  });

  it('ยกเลิกระหว่างทำแล้วไม่ได้ไฟล์', async () => {
    let made = 0;
    function* endless(): Generator<Cell[]> {
      while (true) yield [['count', made++]];
    }
    expect(await writeXlsx([sheet(endless())], () => made > 1000)).toBeNull();
    expect(made).toBeLessThan(2000);
  });
});
