import type {
  DeviceProfile,
  Discount,
  DiscountTotals,
  DocType,
  OrderCreate,
  PaymentAmount,
  PullResponse,
  PushResult,
  RefundedBill,
  ShiftClose,
  ShiftOpen,
  StockPull,
  TicketCancelReason,
  TicketClaim,
} from '@pos/core';
import { Dexie, type EntityTable, type Table } from 'dexie';
import { LocalError } from './local-error.ts';
import { TAB_ID } from './sale-tab.ts';
import type { SaleClock } from './sale-time.ts';
import { shareOldTickets } from './ticket-upgrade.ts';

type Row<Name extends keyof PullResponse> = PullResponse[Name] extends (infer Item)[]
  ? Item
  : never;

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** เครื่องที่จับคู่แล้ว */
export type EnrolledDevice = {
  deviceId: string;
  shopId: string;
  branchId: string;
  registerId: string;
};

export type NewOperation = {
  /** UUIDv7 ที่ผู้สร้างงานกำหนด สั่งซ้ำด้วยรหัสเดิมได้งานเดียว */
  opId: string;
  /** ชนิดงาน เช่น `order.create` */
  type: string;
  /** รหัสของสิ่งที่งานนี้สร้าง เช่น รหัสบิล */
  entityId: string;
  /** เวลาที่เกิดในเครื่อง แบบ ISO 8601 */
  occurredAt: string;
  payload: JsonValue;
};

/** เลขที่ออกให้เอกสารหนึ่งใบ */
export type IssuedDocument = { seriesId: string; docType: DocType; prefix: string; docNo: number };

export type Operation = NewOperation & {
  /** เลขที่ออกพร้อมงานนี้ สั่งซ้ำจึงได้เลขเดิม ไม่ส่งขึ้นเซิร์ฟเวอร์เพราะอยู่ในเนื้อหาแล้ว */
  document?: IssuedDocument;
  /** สิ่งที่ใบคืนเงินต้องแสดงจากบิลเดิม มีเฉพาะ `refund.create` ไม่ส่งขึ้นเซิร์ฟเวอร์ และยังอยู่แม้บิลเดิมถูกล้างจากเครื่อง */
  refundedBill?: RefundedBill;
  /** ลำดับงานของเครื่องนี้ เริ่มที่ 1 และไม่ข้าม */
  seq: number;
  /** มีค่าเท่า `seq` จนกว่าจะส่งสำเร็จ แล้วจึงถูกลบ ดัชนีนี้จึงมีเฉพาะงานที่ยังไม่ส่ง */
  pendingSeq?: number;
  /** เวลาที่เซิร์ฟเวอร์ตอบรับ ตามนาฬิกาของเครื่อง (มิลลิวินาที) */
  sentAt?: number;
  result?: Pick<PushResult, 'status' | 'errorCode'>;
};

/** ผลการติดต่อเซิร์ฟเวอร์ เวลาทั้งหมดเป็นมิลลิวินาทีตามนาฬิกาของเครื่อง */
export type SyncRecord = {
  /** เวลาขายจริงที่เซิร์ฟเวอร์ตอบครั้งล่าสุด ใช้แสดงเท่านั้น */
  contactAt: number;
  /** เวลาที่ผ่านไปหลังจากนั้น สะสมทีละช่วง หมุนนาฬิกาย้อนจึงไม่ลด */
  offlineMs: number;
  /** นาฬิกาตอนที่บวก `offlineMs` ครั้งล่าสุด */
  seenAt: number;
  /** เวลาเซิร์ฟเวอร์ตอน `seenAt` นับต่อเองตอนไม่มีเน็ต ไม่มีคือยังไม่เคยได้จากเซิร์ฟเวอร์ */
  serverMs?: number;
  /** นาฬิกาเครื่องเร็วกว่าเซิร์ฟเวอร์เท่าไร */
  clockSkewMs: number;
  /** งานของเครื่องนี้ที่เซิร์ฟเวอร์กักไว้และเจ้าของยังไม่ได้จัดการ */
  quarantined: number;
  /** จำนวนงานที่เซิร์ฟเวอร์ไม่รับคำขอ จึงยังอยู่ในคิว */
  stuck: number;
};

/** จำนวนงานที่ยังไม่ส่งจากการจับคู่ครั้งก่อนในเบราว์เซอร์นี้ */
export type PreviousQueues = {
  /** ร้านเดียวกัน แอปกำลังส่งให้ */
  waiting: number;
  /** งานใน `waiting` ที่เซิร์ฟเวอร์ไม่รับคำขอ ลองใหม่เองเรื่อย ๆ แต่ควรให้คนดู */
  stuck: number;
  /** ร้านเดียวกัน แต่เซิร์ฟเวอร์ไม่ให้ส่งแทน */
  refused: number;
  /** ของร้านอื่น ไม่ส่ง */
  otherShop: number;
};

/** จำนวนครั้งที่ใส่ PIN ผิดติดกัน และเวลาที่ลองใหม่ได้ (มิลลิวินาที) */
export type PinAttempts = { wrong: number; pausedUntil: number };

/** สิ่งที่เครื่องจำไว้ให้คนเข้าใช้ตอนไม่มีเน็ต */
export type DeviceAccess = {
  profile: DeviceProfile | null;
  revoked: boolean;
  /** แยกตามรหัสพนักงาน */
  pinAttempts: Record<string, PinAttempts>;
};

/** ตัวเลือกหนึ่งตัวในบิลที่ทำอยู่ เก็บชื่อและราคาตอนใส่บิล */
export type CartModifier = Pick<Row<'modifiers'>, 'id' | 'name' | 'priceSatang'>;

/** หนึ่งแถวในบิลที่ทำอยู่ เก็บชื่อและราคาตอนใส่บิล การแก้สินค้าระหว่างนั้นจึงไม่เปลี่ยนยอดที่บอกลูกค้าแล้ว */
export type CartLine = Pick<Row<'products'>, 'name' | 'sellBy' | 'unitName' | 'taxCategory'> & {
  id: number;
  productId: string;
  unitPriceSatang: number;
  /** บิลที่ค้างจากแอปรุ่นก่อน B3 ไม่มีช่องนี้ */
  modifiers?: readonly CartModifier[];
  modifiersSatang: number;
  /** หน่วย 1/1000 เช่น 1 ชิ้นคือ 1000 */
  qtyMilli: number;
  /** ตัดสต๊อกเมื่อขาย บิลที่ค้างจากแอปรุ่นก่อน B5 ไม่มีช่องนี้ */
  trackStock?: boolean;
  /** สิ่งที่คนขายใส่ ไม่ใช่ยอดที่คิดแล้ว ไม่มีคือไม่ลด */
  discount?: Discount;
};

/** กลับบ้านหรือกินที่ร้าน ใช้เฉพาะร้านที่ใช้เลขคิว */
export type CartChannel = Extract<OrderCreate['channel'], 'takeaway' | 'dine_in'>;

/** เจ้าของอนุมัติส่วนลดของบิลที่มียอดเท่านี้ */
export type DiscountApproval = DiscountTotals & {
  approvedBy: string;
  /** แบบ ISO 8601 */
  approvedAt: string;
};

type CartDiscount = {
  /** ส่วนลดทั้งบิล */
  discount: Discount | null;
  /** ใช้ได้กับบิลที่เจ้าของเห็นเท่านั้น บิลเปลี่ยนแล้วต้องล้าง */
  approval: DiscountApproval | null;
};

/** บิลที่ทำอยู่ */
export type Cart = CartDiscount & { lines: readonly CartLine[]; channel: CartChannel };

/** บิลที่พักไว้ เก็บเหมือนบิลที่ทำอยู่ทุกช่อง รวมการอนุมัติส่วนลด */
export type HeldBill = Cart & {
  id: string;
  /** แบบ ISO 8601 */
  heldAt: string;
};

/**
 * บิลเปิดค้างของโต๊ะ ทั้งที่เปิดจากเครื่องนี้และเครื่องอื่น (ADR R3-01)
 * แถวยังอยู่หลังจ่ายหรือยกเลิกหมด จนเซิร์ฟเวอร์บอกว่าโต๊ะว่าง คำตอบที่มาช้าจึงเปิดโต๊ะกลับมาไม่ได้
 */
export type Ticket = {
  id: string;
  tableId: string;
  /** ชื่อตอนเปิดโต๊ะ เจ้าของแก้ชื่อระหว่างนั้นไม่เปลี่ยนบิลนี้ */
  tableName: string;
  openedBy: string;
  /** แบบ ISO 8601 */
  openedAt: string;
  /** รอบที่ยังไม่กดสั่ง */
  draft: readonly CartLine[];
  /** บิลที่คิดเงินค้างไว้พร้อมส่วนลด ต้องล้างเมื่อสั่งเพิ่มหรือยกเลิก */
  bill: Cart | null;
  /** บิลหลักที่รวมเข้าไป ไม่มีคือเป็นบิลหลักเอง */
  mergedInto?: string | null;
  /** เครื่องที่กำลังคิดเงินตามที่รู้ล่าสุด รวมเครื่องนี้ด้วย */
  claim?: TicketClaim | null;
  /** ที่ซึ่งเซิร์ฟเวอร์รู้ ระหว่างที่การย้ายจากเครื่องนี้ยังไม่ได้คำตอบ (ADR R4-01) */
  serverPlace?: Pick<Ticket, 'tableId' | 'tableName' | 'mergedInto'>;
};

/** การย้ายจากเครื่องนี้ ใช้บอกคนขายเมื่อเครื่องอื่นย้ายหรือคิดเงินไปก่อน */
export type SentMove = {
  id: string;
  ticketId: string;
  /** บิลที่รวมด้วย `null` คือย้ายไปโต๊ะว่าง */
  intoId: string | null;
  from: { id: string; name: string };
  to: { id: string; name: string };
  /** เซิร์ฟเวอร์ตอบแล้วว่าบิลไม่ได้ไปถึงปลายทาง */
  isLost: boolean;
};

/** รายการที่สั่งแล้ว เพิ่มอย่างเดียว ห้ามแก้ (ADR R1-01) */
export type TicketItem = {
  id: string;
  ticketId: string;
  /** รายการที่กดสั่งพร้อมกันมีรหัสเดียวกัน */
  roundId: string;
  /** ลำดับในรอบ */
  position: number;
  orderedBy: string;
  /** แบบ ISO 8601 */
  orderedAt: string;
  /** จุดที่สั่ง ไม่มีคือสั่งจากเครื่องนี้ */
  registerName?: string;
  /** โต๊ะที่คนสั่งเห็นตอนสั่ง ไม่มีเมื่อสั่งจากแอปรุ่นก่อน R4 */
  tableName?: string | null | undefined;
  line: CartLine;
};

/** การยกเลิกรายการที่สั่งแล้ว เพิ่มอย่างเดียว */
export type TicketCancel = {
  id: string;
  ticketId: string;
  itemId: string;
  qtyMilli: number;
  reason: TicketCancelReason;
  cancelledBy: string;
  /** แบบ ISO 8601 */
  cancelledAt: string;
};

/** บิลใบไหนคิดเงินรายการไหนไปแล้วเท่าไร เพิ่มอย่างเดียว */
export type TicketSettlement = {
  orderId: string;
  itemId: string;
  ticketId: string;
  qtyMilli: number;
};

/** โต๊ะของบิลที่ทำอยู่ `pay` คือกำลังคิดเงิน จึงแก้รายการไม่ได้ */
export type CartTable = Pick<Ticket, 'tableId' | 'tableName' | 'openedBy' | 'openedAt'> & {
  ticketId: string;
  mode: 'order' | 'pay';
  /** รายการที่บิลนี้คิดเงิน กำหนดตอนเปิดหน้าคิดเงิน ไม่มีเมื่อค้างจากแอปรุ่นก่อน R3 */
  items?: readonly { itemId: string; qtyMilli: number }[];
  /** บิลนี้คิดเงินเฉพาะ `items` ที่เลือก ที่เหลือยังค้างที่โต๊ะ (ADR R4-02) */
  isSplit?: true;
  /** การจองของเครื่องอื่นที่คนขายเห็นแล้วยังคิดเงินต่อ ถ้าเปลี่ยนไปจากนี้ต้องหยุดบอก */
  seenClaim?: TicketClaim | null;
  /** อัตราค่าบริการตอนเปิดหน้าคิดเงิน เจ้าของเปลี่ยนทีหลังแล้วบิลนี้ไม่เปลี่ยน ไม่มีคือไม่คิด (ADR R5-01) */
  serviceChargeBp?: number;
  /** คนขายกดไม่คิดค่าบริการในบิลนี้ */
  isServiceChargeWaived?: true;
};

/** ยอดที่รับแล้วของบิลที่ทำอยู่ คนขายเป็นผู้ยืนยัน */
export type CartPayment = PaymentAmount & {
  /** แบบ ISO 8601 */
  paidAt: string;
};

/** ยอดคงเหลือชุดล่าสุดจากเซิร์ฟเวอร์ รวมงานของเครื่องนี้ถึงลำดับ `lastSeq` แล้ว (ADR D1-01) */
export type StockSnapshot = Pick<StockPull, 'serverTime' | 'lastSeq'> & {
  /** หน่วย 1/1000 ตามรหัสสินค้า ไม่มีคือ 0 */
  onHand: Record<string, number>;
};

/** กะที่เปิดอยู่ของเครื่องนี้ (ADR B5-01) */
export type OpenShift = ShiftOpen & { id: string };

/** การยืนยันยอดนับของกะที่เปิดอยู่ บันทึกก่อนแสดงยอดที่ควรมี */
export type ShiftCount = Pick<
  ShiftClose,
  'countTimes' | 'firstCountedSatang' | 'firstExpectedSatang'
> & {
  shiftId: string;
  /** รหัสของการยืนยันครั้งล่าสุด สั่งซ้ำจึงไม่นับเพิ่ม */
  lastId: string;
};

type State = {
  device: EnrolledDevice;
  /** เบราว์เซอร์นี้เปลี่ยนไปใช้เครื่องอื่นแล้ว ฐานนี้จึงรับงานใหม่ไม่ได้ */
  replacedBy: string;
  /** ฐานที่เลิกใช้แล้วและเซิร์ฟเวอร์รับครบแล้ว */
  handedOver: true;
  /** ไม่มีคือยังไม่ได้ดู หรือไม่มีอะไรค้าง */
  previous: PreviousQueues;
  /** ต้องตรวจฐานที่ `handedOver` อีกครั้ง เพราะเซิร์ฟเวอร์อาจทำงานของฐานนั้นหาย */
  previousRecheck: true;
  lastSeq: number;
  /** งานล่าสุดที่เซิร์ฟเวอร์ตอบรับ เรียงตามเวลาที่ตอบ ไม่ใช่ลำดับงาน (ADR A11-01) */
  lastSavedOpId: string;
  /** กำลังส่งงานที่เซิร์ฟเวอร์ทำหายซ้ำ งานที่ค้างถึงลำดับนี้คือส่วนที่เหลือ ไม่มีคือไม่ได้ส่งซ้ำอยู่ */
  resendUntil: number;
  /**
   * ข้อมูลร้านที่ได้รับแล้ว `complete` เป็นจริงเมื่อเคยได้ครบทุกชุด `rowsVersion` บอกว่าแอปรุ่นไหนเก็บ
   * `restoreId` คือการกู้ฐานข้อมูลครั้งล่าสุดที่เซิร์ฟเวอร์บอก
   */
  pull: { cursor: number; complete: boolean; rowsVersion?: number; restoreId?: string | null };
  /** รหัสแถวที่ได้แล้วของแต่ละตาราง ระหว่างดึงใหม่ตั้งแต่ต้น ใช้หาแถวที่เซิร์ฟเวอร์ไม่มีแล้ว */
  pullSeen: Record<string, string[]>;
  /** ชื่อร้านก่อนแก้ครั้งแรก ใช้กับเอกสารจากแอปรุ่นก่อน C7 ซึ่งไม่มีชื่อในเนื้อหา ไม่มีคือยังไม่เคยแก้ */
  firstShopName: string;
  context: PullResponse['context'] & Pick<PullResponse, 'serverTime'>;
  access: DeviceAccess;
  sync: SyncRecord;
  /** ส่วนต่างที่ใช้คิดเวลาขายจริง ไม่มีคือยังไม่เคยรู้เวลาเซิร์ฟเวอร์ */
  saleClock: SaleClock;
  stock: StockSnapshot;
  /** ต้องขอยอดทั้งหมดครั้งถัดไป */
  stockRecheck: true;
  /** บิลที่ทำอยู่ งานปิดบิลต้องล้างใน transaction เดียวกับที่บันทึกบิล ไม่งั้นบิลที่จ่ายแล้วกลับมาให้ขายซ้ำ */
  cart: readonly CartLine[];
  /** บิลที่พักเรียงจากเก่าสุด อยู่ในเครื่องนี้เท่านั้น ปิดกะไม่ได้จนกว่าจะว่าง */
  heldBills: readonly HeldBill[];
  /** เลขล่าสุดที่ออกแล้วของแต่ละชุดเลข */
  docNumbers: Record<string, number>;
  /** แท็บที่ขายอยู่ การเขียนที่เกี่ยวกับบิลต้องตรวจด้วย `requireSaleTab` */
  saleTab: string;
  /** ของบิลใน `cart` ต้องล้างพร้อมกัน */
  cartChannel: CartChannel;
  /** ของบิลใน `cart` ต้องล้างพร้อมกัน */
  cartDiscount: CartDiscount;
  /** ของบิลใน `cart` ต้องล้างพร้อมกัน มียอดแล้วห้ามแก้บิล */
  cartPayments: readonly CartPayment[];
  /** ของบิลใน `cart` ต้องเปลี่ยนพร้อมกัน ไม่มีคือบิลหน้าร้าน */
  cartTable: CartTable;
  /** เลขล่าสุดของโต๊ะที่เครื่องนี้มี ไม่มีคือยังไม่เคยได้จากเซิร์ฟเวอร์ */
  ticketRev: number;
  /** ต้องถามชุดเต็มครั้งถัดไป เพราะยังมีรอบที่ไม่รู้ว่าเซิร์ฟเวอร์รับและคิดเงินไปแล้วหรือยัง */
  ticketRecheck: true;
  /** ครั้งล่าสุดที่เซิร์ฟเวอร์บอกโต๊ะ ตามเวลาขายจริง (มิลลิวินาที) */
  ticketsAt: number;
  sentMoves: readonly SentMove[];
  /** ไม่มีคือยังไม่เปิดกะ */
  shift: OpenShift;
  /** ของกะใน `shift` ต้องลบพร้อมกัน */
  shiftCount: ShiftCount;
  /** เลขคิวล่าสุดของแต่ละวันที่ขาย วันที่ใช้ล่าสุดอยู่ก่อน */
  queue: readonly { businessDate: string; last: number }[];
};
type StateRow = { [Key in keyof State]: { key: Key; value: State[Key] } }[keyof State];

export const NO_PREVIOUS: PreviousQueues = { waiting: 0, stuck: 0, refused: 0, otherShop: 0 };

/** strict: ถือว่าบันทึกแล้วต่อเมื่อเบราว์เซอร์สั่งเขียนลงดิสก์แล้ว (ADR T4-04) */
const DATABASE_OPTIONS = { chromeTransactionDurability: 'strict', cache: 'disabled' } as const;

export const databaseName = (deviceId: string) => `pos-${deviceId}`;
/** `undefined` คือไม่ใช่ฐานของเครื่องที่จับคู่ */
export const deviceIdOf = (name: string) =>
  /^pos-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(name)?.[1];

/** ใช้แทนรหัสเครื่องของฐานลองขาย รหัสเครื่องจริงเป็น UUID จึงไม่ซ้ำกัน (ADR E2-01) */
export const PRACTICE_ID = 'practice';
export const PRACTICE_NAME = databaseName(PRACTICE_ID);

/**
 * ฐานข้อมูลของเครื่องที่จับคู่หนึ่งครั้ง (ADR A3-01)
 * แก้โครงได้ด้วยการเพิ่ม version ใหม่เท่านั้น ห้ามแก้หรือลบของเดิม เพราะต้องย้อนรุ่นแอปได้
 */
export class DeviceDatabase extends Dexie {
  declare state: Table<StateRow, keyof State>;
  declare shops: EntityTable<Row<'shops'>, 'id'>;
  declare taxProfiles: EntityTable<Row<'taxProfiles'>, 'id'>;
  declare branches: EntityTable<Row<'branches'>, 'id'>;
  declare registers: EntityTable<Row<'registers'>, 'id'>;
  declare staff: EntityTable<Row<'staff'>, 'id'>;
  declare categories: EntityTable<Row<'categories'>, 'id'>;
  declare products: EntityTable<Row<'products'>, 'id'>;
  declare productBarcodes: EntityTable<Row<'productBarcodes'>, 'id'>;
  declare modifierGroups: EntityTable<Row<'modifierGroups'>, 'id'>;
  declare modifiers: EntityTable<Row<'modifiers'>, 'id'>;
  declare productModifierGroups: Table<Row<'productModifierGroups'>, [string, string]>;
  declare diningTables: EntityTable<Row<'diningTables'>, 'id'>;
  declare tickets: EntityTable<Ticket, 'id'>;
  declare ticketItems: EntityTable<TicketItem, 'id'>;
  declare ticketCancels: EntityTable<TicketCancel, 'id'>;
  declare ticketSettlements: Table<TicketSettlement, [string, string]>;
  declare operations: Table<Operation, number>;

  constructor(deviceId: string) {
    super(databaseName(deviceId), DATABASE_OPTIONS);
    this.version(1).stores({
      state: 'key',
      shops: 'id',
      taxProfiles: 'id',
      branches: 'id',
      registers: 'id',
      staff: 'id',
      categories: 'id',
      products: 'id',
      productBarcodes: 'id',
      modifierGroups: 'id',
      modifiers: 'id',
      productModifierGroups: '[productId+groupId]',
      operations: 'seq, &opId, entityId, pendingSeq',
    });
    // หาบิลจากเลข และใบคืนจากบิล โดยไม่ต้องอ่านทุกงาน
    this.version(2).stores({
      operations: 'seq, &opId, entityId, pendingSeq, document.docNo, payload.orderId',
    });
    this.version(3).stores({ diningTables: 'id' });
    // หนึ่งโต๊ะมีหลายบิลได้ใน R4 `tableId` จึงไม่บังคับให้ไม่ซ้ำ
    this.version(4).stores({
      tickets: 'id, tableId',
      ticketItems: 'id, ticketId',
      ticketCancels: 'id, ticketId',
    });
    // ดัชนีใหม่ของงานใช้หางานของโต๊ะที่ยังไม่ส่ง โดยไม่ต้องอ่านบิลที่ค้างทั้งหมด
    this.version(5)
      .stores({
        ticketSettlements: '[orderId+itemId], ticketId',
        operations:
          'seq, &opId, entityId, pendingSeq, document.docNo, payload.orderId, [type+pendingSeq]',
      })
      .upgrade(shareOldTickets);
  }

  /** บิลในฐานนี้เป็นบิลทดสอบ ใช้ตัดสินเฉพาะสิ่งที่แสดง ห้ามใช้แยกทางคิดเงินหรือบันทึก */
  get isPractice(): boolean {
    return this.name === PRACTICE_NAME;
  }

  async readState<Key extends keyof State>(key: Key): Promise<State[Key] | undefined> {
    return (await this.state.get(key))?.value as State[Key] | undefined;
  }

  async writeState<Key extends keyof State>(key: Key, value: State[Key]): Promise<void> {
    await this.state.put({ key, value } as StateRow);
  }

  /**
   * เรียกใน transaction ก่อนอ่านทุกครั้ง เพราะถ้าผู้ใช้ล้างข้อมูลขณะแอปเปิดอยู่
   * Dexie จะสร้างฐานเปล่าให้ใหม่เอง และจะดูเหมือนไม่มีงานค้าง
   */
  async requireDevice(): Promise<EnrolledDevice> {
    const device = await this.readState('device');
    if (!device) throw new LocalError('not_enrolled');
    return device;
  }

  /** เรียกใน transaction ก่อนเขียนทุกครั้ง อีกแท็บอาจจับคู่เครื่องใหม่ไปแล้ว */
  async requireActiveDevice(): Promise<EnrolledDevice> {
    const device = await this.requireDevice();
    if (await this.readState('replacedBy')) throw new LocalError('device_replaced');
    return device;
  }

  /** เรียกใน transaction ก่อนเขียนข้อมูลของหน้าขาย แท็บที่ถูกแย่งสิทธิ์อาจยังไม่รู้ตัว (ADR A5-02) */
  async requireSaleTab(): Promise<void> {
    await this.requireActiveDevice();
    if ((await this.readState('saleTab')) !== TAB_ID) throw new LocalError('tab_replaced');
  }
}

/** จำว่าเบราว์เซอร์นี้ใช้เครื่องไหนอยู่ */
export class AppDatabase extends Dexie {
  declare current: Table<{ key: 'device'; deviceId: string }, 'device'>;

  constructor() {
    super('pos-app', DATABASE_OPTIONS);
    this.version(1).stores({ current: 'key' });
  }
}
