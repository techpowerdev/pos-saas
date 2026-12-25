import { Deflate } from 'fflate';

type Bytes = Uint8Array<ArrayBuffer>;

const DEFLATED = 8;
const VERSION = 20;
/** 1 ม.ค. 1980 เวลาในไฟล์ zip ไม่มีเขตเวลา จึงใช้ค่าคงที่ */
const FIXED_DATE = 0x21;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});
function updateCrc(crc: number, bytes: Uint8Array): number {
  let next = crc;
  for (const byte of bytes) next = (next >>> 8) ^ (CRC_TABLE[(next ^ byte) & 0xff] ?? 0);
  return next;
}

/** `[ขนาดเป็นไบต์, ค่า]` เรียงแบบ little-endian */
function pack(...fields: [size: 2 | 4, value: number][]): Bytes {
  const view = new DataView(new ArrayBuffer(fields.reduce((sum, [size]) => sum + size, 0)));
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return new Uint8Array(view.buffer);
}

/**
 * ไฟล์ zip ที่บีบเนื้อหาทีละช่วง และบอกขนาดไว้หน้าไฟล์ย่อยทุกไฟล์
 * ตัวเขียนแบบทีละช่วงของ fflate บอกขนาดไว้ท้ายไฟล์ย่อย ซึ่ง LibreOffice เปิดไม่ได้
 */
export class ZipWriter {
  private readonly parts: Bytes[] = [];
  private readonly directory: Bytes[] = [];
  private size = 0;

  /** เรียก `end` ของไฟล์นี้ก่อนเริ่มไฟล์ถัดไป ชื่อเป็น ASCII */
  start(path: string): { push: (text: string) => void; end: () => void } {
    const encoder = new TextEncoder();
    const name = encoder.encode(path);
    const chunks: Bytes[] = [];
    let crc = 0xffffffff;
    let length = 0;
    const deflate = new Deflate((chunk) => chunks.push(chunk as Bytes));
    const push = (text: string) => {
      const bytes = encoder.encode(text);
      crc = updateCrc(crc, bytes);
      length += bytes.length;
      deflate.push(bytes);
    };
    const end = () => {
      deflate.push(new Uint8Array(0), true);
      const info = pack(
        [2, VERSION],
        [2, 0],
        [2, DEFLATED],
        [2, 0],
        [2, FIXED_DATE],
        [4, ~crc],
        [4, chunks.reduce((sum, chunk) => sum + chunk.length, 0)],
        [4, length],
        [2, name.length],
        [2, 0],
      );
      const place = pack([2, 0], [2, 0], [2, 0], [4, 0], [4, this.size]);
      this.directory.push(pack([4, 0x02014b50], [2, VERSION]), info, place, name);
      this.add(pack([4, 0x04034b50]), info, name, ...chunks);
    };
    return { push, end };
  }

  finish(type: string): Blob {
    const start = this.size;
    const count = this.directory.length / 4;
    this.add(...this.directory);
    const length = this.size - start;
    this.add(
      pack(
        [4, 0x06054b50],
        [2, 0],
        [2, 0],
        [2, count],
        [2, count],
        [4, length],
        [4, start],
        [2, 0],
      ),
    );
    return new Blob(this.parts, { type });
  }

  private add(...parts: Bytes[]): void {
    for (const part of parts) this.size += part.length;
    this.parts.push(...parts);
  }
}
