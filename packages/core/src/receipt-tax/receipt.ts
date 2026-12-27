import { formatBaht, formatQuantity } from '../platform/index.ts';
import { serviceChargeLabel, tableLabel } from '../restaurant/index.ts';
import { CHANNEL_NAMES, METHOD_NAMES, paymentTotals } from '../selling/index.ts';
import type { OrderCreate } from '../sync/index.ts';
import { calendarDate } from './calendar-date.ts';
import { formatDocumentNo } from './document-no.ts';

/** หัวเอกสารที่ใบเสร็จและใบคืนเงินใช้ร่วมกัน */
export type DocumentHeader = {
  document: { prefix: string; docNo: number };
  shopName: string;
  timeZone: string;
  /** แถวที่เอกสารอ้าง ไม่ใช่แถวล่าสุดของร้าน (ADR C1-01) */
  taxProfile: { legalName: string | null; taxId: string | null; address: string | null };
  registerCode: string | null;
  /** `null` คือคนขายถูกลบออกจากเครื่องแล้ว */
  staffName: string | null;
};

/** สิ่งที่ใบเสร็จต้องรู้ ยอดทุกช่องมาจากบิลที่บันทึกแล้ว */
export type ReceiptSource = DocumentHeader & {
  order: OrderCreate;
  /** บิลทดสอบ ต้องใช้เป็นหลักฐานไม่ได้ */
  isPractice: boolean;
};

/** บอกหน้าที่ของบรรทัด ขนาดตัวหนังสือเป็นเรื่องของตัววาด */
export type ReceiptStyle =
  'shop' | 'seller' | 'title' | 'queue' | 'note' | 'info' | 'item' | 'detail' | 'amount' | 'total';

export type ReceiptLine =
  | { style: ReceiptStyle; text: string /** ชิดขวาในบรรทัดเดียวกัน */; value?: string }
  | { style: 'rule' };

const FOOTER = 'ขอบคุณที่อุดหนุน';
const BUDDHIST_YEARS = 543;

/** เช่น 24/12/2569 17:34 ตามเวลาของร้าน */
function momentText(at: Date, timeZone: string): string {
  const [year, month, day] = calendarDate(at, timeZone).split('-');
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  return `${day}/${month}/${Number(year) + BUDDHIST_YEARS} ${time}`;
}

export function headerLines(
  source: DocumentHeader,
  { title, at }: { title: string; at: string },
): ReceiptLine[] {
  const { document, shopName, timeZone, taxProfile, registerCode, staffName } = source;
  const { legalName, taxId, address } = taxProfile;
  const seller = [legalName, address, taxId && `เลขประจำตัวผู้เสียภาษี ${taxId}`];
  const register = registerCode && `จุดคิดเงิน ${registerCode}`;
  const staff = staffName && `โดย ${staffName}`;
  return [
    { style: 'shop', text: shopName },
    ...seller.flatMap((text): ReceiptLine[] => (text ? [{ style: 'seller', text }] : [])),
    { style: 'title', text: title },
    { style: 'rule' },
    {
      style: 'info',
      text: formatDocumentNo(document.prefix, document.docNo),
      value: momentText(new Date(at), timeZone),
    },
    ...(register || staff
      ? [{ style: 'info' as const, text: register || '', ...(staff && { value: staff }) }]
      : []),
    { style: 'rule' },
  ];
}

/** ไม่มีเลขบิล ข้อมูลผู้เสียภาษี และคำว่าใบเสร็จรับเงิน */
function practiceHeaderLines(source: ReceiptSource): ReceiptLine[] {
  const { order, shopName, timeZone, staffName } = source;
  return [
    { style: 'shop', text: shopName },
    { style: 'title', text: 'บิลทดสอบ' },
    { style: 'note', text: 'ไม่ใช่หลักฐานรับเงิน' },
    { style: 'rule' },
    {
      style: 'info',
      text: momentText(new Date(order.soldAt), timeZone),
      ...(staffName && { value: `โดย ${staffName}` }),
    },
    { style: 'rule' },
  ];
}

function queueLines({ queueNo, channel, table }: OrderCreate): ReceiptLine[] {
  if (table) return [{ style: 'queue', text: tableLabel(table.name) }, { style: 'rule' }];
  if (!queueNo) return [];
  const channelName = CHANNEL_NAMES[channel];
  return [
    { style: 'queue', text: `คิว ${queueNo}` },
    ...(channelName ? [{ style: 'note' as const, text: channelName }] : []),
    { style: 'rule' },
  ];
}

/** เช่น "2" หรือ "0.85 กก." */
export const quantityText = ({
  qtyMilli,
  sellBy,
  unitName,
}: Pick<OrderCreate['lines'][number], 'qtyMilli' | 'sellBy' | 'unitName'>): string =>
  `${formatQuantity(qtyMilli)}${sellBy === 'weight' ? ` ${unitName}` : ''}`;

function itemLines(line: OrderCreate['lines'][number]): ReceiptLine[] {
  const isWeighed = line.sellBy === 'weight';
  const lines: ReceiptLine[] = [
    {
      style: 'item',
      text: `${quantityText(line)} ${line.name}`,
      value: formatBaht(line.grossSatang),
    },
  ];
  if (line.modifiers.length > 0) {
    lines.push({ style: 'detail', text: line.modifiers.map(({ name }) => name).join(', ') });
  }
  if (line.qtyMilli !== 1000) {
    const unitPrice = formatBaht(line.unitPriceSatang + line.modifiersSatang);
    lines.push({
      style: 'detail',
      text: `${isWeighed ? line.unitName : 'หน่วย'}ละ ${unitPrice}`,
    });
  }
  if (line.lineDiscountSatang > 0) {
    lines.push({ style: 'detail', text: 'ส่วนลด', value: formatBaht(-line.lineDiscountSatang) });
  }
  return lines;
}

function totalLines(order: OrderCreate): ReceiptLine[] {
  const { itemsSatang, billDiscountSatang, serviceChargeSatang, totalSatang, payments } = order;
  const lines: ReceiptLine[] = [];
  const add = (text: string, satang: number) =>
    lines.push({ style: 'amount', text, value: formatBaht(satang) });

  if (billDiscountSatang > 0 || serviceChargeSatang > 0) add('รวมรายการ', itemsSatang);
  if (billDiscountSatang > 0) add('ส่วนลดท้ายบิล', -billDiscountSatang);
  if (serviceChargeSatang > 0) add(serviceChargeLabel(order.serviceChargeBp), serviceChargeSatang);
  lines.push({ style: 'total', text: 'รวม', value: formatBaht(totalSatang) });

  const methodCount = new Set(payments.map(({ method }) => method)).size;
  if (methodCount > 1) lines.push({ style: 'amount', text: `จ่าย ${methodCount} วิธี` });
  for (const { method, amountSatang, tenderedSatang } of payments) {
    add(METHOD_NAMES[method], tenderedSatang ?? amountSatang);
  }
  const { changeSatang } = paymentTotals(totalSatang, payments);
  if (changeSatang > 0) add('เงินทอน', changeSatang);
  return lines;
}

/** เนื้อหาใบเสร็จตามลำดับบนกระดาษ ไม่คิดเงินใหม่ และไม่รู้ว่าจะแสดงบนจอหรือพิมพ์ */
export function composeReceipt(source: ReceiptSource): ReceiptLine[] {
  const { order, isPractice } = source;
  // ใบกำกับภาษีต้องมีรายการมากกว่านี้ ถ้าปล่อยผ่านจะได้ใบที่ชื่อไม่ตรงกับเลข
  if (order.document.docType !== 'receipt') {
    throw new RangeError(`ยังจัดหน้าเอกสารชนิด ${order.document.docType} ไม่ได้`);
  }
  return [
    ...(isPractice
      ? practiceHeaderLines(source)
      : headerLines(source, { title: 'ใบเสร็จรับเงิน', at: order.soldAt })),
    ...queueLines(order),
    ...order.lines.flatMap(itemLines),
    { style: 'rule' },
    ...totalLines(order),
    ...(isPractice ? [] : ([{ style: 'rule' }, { style: 'note', text: FOOTER }] as const)),
  ];
}

/** ใบเสร็จเป็นข้อความทีละบรรทัด สำหรับโปรแกรมอ่านจอ */
export const receiptText = (lines: readonly ReceiptLine[]): string[] =>
  lines.flatMap((line) =>
    line.style === 'rule' ? [] : [[line.text, line.value].filter(Boolean).join(' ')],
  );
