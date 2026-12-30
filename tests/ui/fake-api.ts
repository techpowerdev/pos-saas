import {
  type AuditLog,
  type Catalog,
  type CatalogModifierGroup,
  type CatalogProduct,
  categoryOrderSchema,
  createCategorySchema,
  createModifierGroupSchema,
  createProductSchema,
  createStockMovementSchema,
  createTablesSchema,
  type DeviceProfile,
  type DiningTable,
  fromJsonNames,
  hashPin,
  type Me,
  type ModifierGroupValues,
  newPhoneCodeSchema,
  type OwnerPhone,
  otpRequestSchema,
  type PullResponse,
  type PushedOperation,
  type PushRequest,
  type PushResponse,
  phoneEnd,
  productImportSchema,
  pushRequestSchema,
  type QuarantineDetail,
  type QuarantineResult,
  type Register,
  type ReportRange,
  type SalesReport,
  type ServerBill,
  type ShiftDetail,
  type ShiftList,
  type ShopName,
  type ShopPromptpay,
  type ShopSettings,
  type ShopSetup,
  type ShopTaxProfile,
  type Staff,
  type StockHistory,
  type StockKind,
  shopPromptpaySchema,
  stockDelta,
  stockMoveSchema,
  tableOrderSchema,
  toJsonNames,
  updateCategorySchema,
  updateIdCardNameSchema,
  updateModifierGroupSchema,
  updateProductSchema,
  updateShopNameSchema,
  updateShopSettingsSchema,
  updateTableSchema,
  updateTaxProfileSchema,
  updateVatDetailsSchema,
  vatChangeSchema,
  vatSchema,
} from '@pos/core';
import type { BrowserContext, Route } from 'playwright';
import { FakeLegal } from './fake-legal.ts';
import { FakeMembership } from './fake-membership.ts';
import { FakeRecovery } from './fake-recovery.ts';
import { type FakeStation, FakeTickets } from './fake-tickets.ts';
import { salesExport } from './sales-export.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const smsCode = '482915';
export const pairingCode = '47296135';

type Call = { path: string; query: URLSearchParams; body: Record<string, unknown> };
type Reply = { status?: number; json: unknown };

/**
 * เซิร์ฟเวอร์จำลองในความจำ ใช้ทดสอบว่าหน้าจอพาไปถูกที่และแสดงผลถูก
 * กฎของเซิร์ฟเวอร์ตัวจริงทดสอบใน tests/image/account.test.ts
 */
export class FakeApi {
  /** ไม่รวมการส่งและดึงที่แอปทำเอง ซึ่งอยู่ใน `syncCalls` */
  readonly calls: string[] = [];
  readonly syncCalls: string[] = [];
  /** งานที่บันทึกแล้ว รหัสละหนึ่งงานเหมือนเซิร์ฟเวอร์จริง */
  readonly received = new Map<string, PushedOperation>();
  /** เครื่องที่ส่งแต่ละงาน */
  private readonly senders = new Map<string, string>();
  /** `false` คือเซิร์ฟเวอร์รุ่นก่อน A11 ซึ่งไม่ดูว่างานหาย */
  findsLost = true;
  /** จำนวนงานในแต่ละคำขอที่มาถึง */
  readonly pushSizes: number[] = [];
  /** งานที่ยังไม่จบ ใหม่สุดก่อน เซิร์ฟเวอร์ตัวจริงทดสอบใน tests/image/quarantine.test.ts */
  quarantine: (QuarantineDetail & { deviceId: string })[] = [];
  /** คำสั่งที่เจ้าของกด */
  readonly decisions: Record<string, unknown>[] = [];
  /** ผลของคำสั่งถัดไป ถ้าไม่ตั้งไว้ถือว่าสำเร็จ */
  nextDecision: Reply | null = null;
  /** จำนวนที่บอกเครื่อง `undefined` คือเซิร์ฟเวอร์รุ่นเก่า */
  quarantined: number | undefined;
  /** ข้อมูลร้านที่เครื่องดึงได้ `null` คือดึงไม่สำเร็จ */
  shopData: PullResponse | null = null;
  /** คืนคำตอบแทนเมื่อไม่รับคำขอนี้ */
  refusePush: (operations: PushedOperation[]) => Reply | null = () => null;
  /** ทำก่อนส่งคำตอบของการส่งงาน คืน false คือเน็ตหลุดหลังบันทึกแล้ว */
  beforePushReply: () => Promise<boolean> = async () => true;
  /** ตอบแทนตามปกติ ใช้จำลองข้อผิดพลาด */
  readonly overrides = new Map<string, Reply>();
  me: Me = { device: null, owner: null };
  online = true;
  /** ทำคำขอถัดไปที่ขึ้นต้นแบบนี้สำเร็จ แต่คำตอบไปไม่ถึงแอป */
  loseReplyTo: string | null = null;
  /** ทำคำขอที่ขึ้นต้นแบบนี้แล้ว แต่ยังไม่ตอบจนกว่า `until` จะจบ */
  slowReply: { to: string; until: Promise<void> } | null = null;
  catalog: Catalog = { vatRegistered: false, categories: [], products: [], modifierGroups: [] };
  /** ชุดที่นำเข้าแล้ว ตามรหัสการนำเข้า */
  readonly imports = new Map<string, number>();
  private rev = 0;
  /** ยอดบนเซิร์ฟเวอร์ ใช้ร่วมกันทั้งเครื่องขายและมือถือเจ้าของ */
  readonly onHand = new Map<string, number>();
  readonly movements: (StockHistory['movements'][number] & { productId: string })[] = [];
  private lastSeq = 0;
  shopName = 'ร้านสมมติ';
  idCardName: string | null = 'สมมติ ตัวอย่าง';
  registers: Register[] = [
    {
      ...{ id: id(1), code: '01', name: 'จุดคิดเงิน 1', takesPayment: true },
      ...{ device: null, previousDevices: [] },
    },
  ];
  /** เครื่องที่เบราว์เซอร์นี้เคยเป็น เซิร์ฟเวอร์จำตอนจับคู่ */
  readonly previousDeviceIds: string[] = [];
  /** ร้านที่จะจับคู่ครั้งต่อไป */
  shopId = id(90);
  /** คำขอส่งงานที่รับแล้ว ตามรหัสเครื่อง */
  readonly pushedDevices: string[] = [];
  /** คนที่เลิกใช้แล้ว */
  archivedStaff: Staff[] = [];
  staff: (Staff & { pin: string })[] = [
    { id: id(11), name: 'เจ้าของสมมติ', role: 'owner', pin: '482915' },
  ];
  discountCapBp = 1000;
  businessType = 'cafe';
  usesQueue: boolean | null = null;
  usesTables = false;
  serviceChargeBp = 0;
  tables: DiningTable[] = [];
  /** ร้านในชุดทดสอบส่วนใหญ่ขายไปแล้ว หน้าเริ่มต้นจึงไม่ขึ้น */
  hasSold = true;
  promptpay: ShopPromptpay['promptpay'] = null;
  /** ช่องที่ไม่ใส่ใช้ค่าว่าง ดู `taxReply` */
  taxProfile: Partial<ShopTaxProfile> & Pick<ShopTaxProfile, 'vatRegistered' | 'taxId'> = {
    vatRegistered: false,
    taxId: null,
  };
  /** เบอร์แบบ +66 ที่ใช้เข้าร้าน `oldPhone` คือเบอร์ที่ยังเอากลับได้ */
  phone = '+66812345678';
  oldPhone: string | null = null;
  phoneChangedAt: string | null = null;
  private nextPhone = '';
  /** เบอร์ที่ขอรหัสเข้าใช้ล่าสุด */
  private signInPhone = '';
  private readonly restorableUntil = () =>
    new Date(Date.parse(this.phoneChangedAt ?? '') + 7 * 86_400_000).toISOString();
  readonly membership = new FakeMembership(id(90), () => this.shopName);
  readonly legal = new FakeLegal();
  readonly recovery = new FakeRecovery(smsCode);
  /** ให้หลายเครื่องใช้ตัวเดียวกันได้ */
  tickets = new FakeTickets();
  auditLogs: AuditLog[] = [];
  /** ตัวกรองของคำขอประวัติล่าสุด */
  auditQuery: Record<string, string> = {};
  /** ตัวเลือกของคำขอรายงานทุกครั้ง */
  readonly reportQueries: Record<string, string>[] = [];
  /** `null` คือตอบว่าไม่พบ ใช้กับชุดทดสอบที่ไม่ได้ดูรายงาน */
  salesReport: ((query: Record<string, string>) => SalesReport) | null = null;
  shiftList: ((query: Record<string, string>) => ShiftList) | null = null;
  readonly shiftDetails = new Map<string, ShiftDetail>();
  readonly exportQueries: ReportRange[] = [];
  /** บิลที่เครื่องค้นได้ด้วยเลขเต็ม */
  readonly bills = new Map<string, ServerBill>();
  /** เวลาเซิร์ฟเวอร์นำหน้านาฬิกาเครื่องเท่านี้ */
  clockAheadMs = 0;
  private readonly now = () => new Date(Date.now() + this.clockAheadMs).toISOString();
  private last = 100;

  async attach(context: BrowserContext): Promise<void> {
    await context.route('**/v1/**', (route) => this.answer(route));
  }

  private async answer(route: Route): Promise<void> {
    if (!this.online) return route.abort('internetdisconnected');
    const request = route.request();
    const url = new URL(request.url());
    const path = `${request.method()} ${url.pathname}`;
    if (url.pathname.startsWith('/v1/sync/')) {
      this.syncCalls.push(path);
      if (!this.overrides.has(path)) return this.answerSync(route, path, url.searchParams);
      // แอปถามเองเป็นรอบเหมือนการซิงก์
    } else if (url.pathname.startsWith('/v1/tickets')) this.syncCalls.push(path);
    else if (path !== 'GET /v1/recoveries/current') this.calls.push(path);
    const { status = 200, json } =
      this.shopMismatch(request.headers()['x-shown-shop-id'], url.pathname) ??
      this.overrides.get(path) ??
      (await this.handle({
        path,
        query: url.searchParams,
        body: fromJsonNames(request.postDataJSON() ?? {}) as Call['body'],
      }));
    // คำตอบที่มาช้าเป็นข้อมูล ณ ตอนที่ทำคำขอ
    const body = structuredClone(toJsonNames(json));
    if (this.slowReply && path.startsWith(this.slowReply.to)) await this.slowReply.until;
    if (this.loseReplyTo && path.startsWith(this.loseReplyTo)) {
      this.loseReplyTo = null;
      return route.abort('connectionreset');
    }
    await route.fulfill({ status, json: body });
  }

  /** เทียบร้านบนจอกับร้านที่เข้าใช้ เหมือน `requireShownShop` ของเซิร์ฟเวอร์ */
  private shopMismatch(shown: string | undefined, path: string): Reply | null {
    // ชุดทดสอบที่ตอบ `/v1/me` แทนถือว่าเบราว์เซอร์เข้าใช้ร้านนั้นอยู่จริง
    const replaced = this.overrides.get('GET /v1/me')?.json as Partial<Me> | undefined;
    const { device, owner } = replaced?.owner ? { ...this.me, ...replaced } : this.me;
    const isShared = /^\/v1\/(me|auth|recoveries|operator|legal|shops|devices\/enroll)(\/|$)/.test(
      path,
    );
    const shopId = owner ? owner.shop?.id : device?.shopId;
    if (shown === undefined || isShared || (!owner && !device) || shown === shopId) return null;
    return FakeApi.refuse(409, 'shop_changed', 'เบราว์เซอร์นี้เข้าใช้อีกร้านแล้ว');
  }

  private async answerSync(route: Route, path: string, query: URLSearchParams): Promise<void> {
    const reply = ({ status = 200, json }: Reply) =>
      route.fulfill({ status, json: toJsonNames(json) });
    if (path.includes(' /v1/sync/quarantine')) {
      const body = fromJsonNames(route.request().postDataJSON() ?? {}) as Call['body'];
      return reply(this.handleQuarantine({ path, query, body }));
    }
    const { device } = this.me;
    if (!device) return reply(FakeApi.refuse(401, 'device_required', 'ต้องจับคู่ก่อน'));
    if (path === 'POST /v1/sync/push') {
      const body = pushRequestSchema.parse(fromJsonNames(route.request().postDataJSON()));
      const isPrevious = this.previousDeviceIds.includes(body.deviceId);
      if (body.deviceId !== device.deviceId && !isPrevious) {
        return reply(FakeApi.refuse(409, 'wrong_device', 'เครื่องนี้ถูกเปลี่ยนการจับคู่แล้ว'));
      }
      this.pushSizes.push(body.operations.length);
      this.pushedDevices.push(body.deviceId);
      const refused = this.refusePush(body.operations);
      if (refused) return reply(refused);
      const missing = this.missingFrom(body);
      if (missing) {
        if (!(await this.beforePushReply())) return route.abort('internetdisconnected');
        const lastRev = this.shopData?.to ?? 0;
        return reply({ json: { results: [], missing, serverTime: this.now(), lastRev } });
      }
      const results = body.operations.map((operation): PushResponse['results'][number] => {
        const isDuplicate = this.received.has(operation.opId);
        if (!isDuplicate) {
          this.receive(operation);
          this.senders.set(operation.opId, body.deviceId);
          if (device.status === 'active' && !isPrevious) {
            this.tickets.receive(operation, this.station(device.deviceId));
          }
        }
        if (isDuplicate) return { opId: operation.opId, status: 'duplicate', errorCode: null };
        return device.status === 'revoked' || isPrevious
          ? { opId: operation.opId, status: 'quarantined', errorCode: 'device_revoked' }
          : { opId: operation.opId, status: 'applied', errorCode: null };
      });
      if (!(await this.beforePushReply())) return route.abort('internetdisconnected');
      const lastRev = this.shopData?.to ?? 0;
      const { quarantined } = this;
      return reply({
        json: { results, serverTime: this.now(), lastRev, quarantined },
      });
    }
    if (device.status === 'revoked') {
      return reply(FakeApi.refuse(401, 'device_revoked', 'เครื่องนี้ถูกถอดออกจากร้านแล้ว'));
    }
    if (path === 'GET /v1/sync/stock') {
      const balances = [...this.onHand].map(([productId, onHandMilli]) => ({
        productId,
        onHandMilli,
      }));
      const { deviceId } = device;
      const serverTime = this.now();
      return reply({ json: { deviceId, serverTime, lastSeq: this.lastSeq, balances } });
    }
    if (!this.shopData) return reply(FakeApi.refuse(500, 'internal', 'ระบบขัดข้อง'));
    const from = Number(query.get('from'));
    if (from > this.shopData.to) return reply(FakeApi.refuse(409, 'cursor_ahead', 'เลขใหม่กว่า'));
    const { shopId, deviceId } = device;
    const changed = <Row extends { rev: number }>(rows: Row[]) =>
      rows.filter(({ rev }) => from === 0 || rev > from);
    const { shops, taxProfiles, registers, staff, categories, products, productBarcodes } =
      this.shopData;
    const page: PullResponse = {
      ...this.shopData,
      shopId,
      deviceId,
      from,
      serverTime: this.now(),
      quarantined: this.quarantined,
      shops: changed(shops).map((shop) => ({ ...shop, id: shopId })),
      taxProfiles: changed(taxProfiles),
      registers: changed(registers),
      staff: changed(staff),
      categories: changed(categories),
      products: changed(products),
      productBarcodes: changed(productBarcodes),
      modifierGroups: changed(this.shopData.modifierGroups),
      modifiers: changed(this.shopData.modifiers),
      productModifierGroups: changed(this.shopData.productModifierGroups),
      diningTables: changed(this.shopData.diningTables),
    };
    return reply({ json: page });
  }

  private station(deviceId: string): FakeStation {
    return {
      deviceId,
      registerName: this.registers.find(({ device }) => device?.id === deviceId)?.name ?? '',
      staffName: (id) => this.staff.find((person) => person.id === id)?.name ?? '',
    };
  }

  private createTaxProfile(input: unknown): void {
    const { registered, taxId = null } = vatSchema.parse(input);
    this.taxProfile = { vatRegistered: registered, taxId };
  }

  /** วันตามเวลาไทย */
  readonly day = (daysAhead: number) =>
    new Date(Date.parse(this.now()) + 7 * 3_600_000 + daysAhead * 86_400_000)
      .toISOString()
      .slice(0, 10);

  private taxReply(): ShopTaxProfile {
    return {
      ...{ legalName: null, address: null, scheduled: null },
      ...{ firstDate: this.day(1), lastDate: this.day(365) },
      ...this.taxProfile,
    };
  }

  scheduleVat(input: unknown): Reply {
    const { effectiveFrom, vat } = vatChangeSchema.parse(input);
    if (vat.registered === this.taxProfile.vatRegistered) {
      return FakeApi.refuse(409, 'vat_change_started', 'สถานะ VAT ของร้านเปลี่ยนไปแล้ว');
    }
    const seller = vat.registered
      ? { legalName: vat.legalName, taxId: vat.taxId, address: vat.address }
      : { legalName: null, taxId: this.taxProfile.taxId, address: null };
    const details = { vatRegistered: vat.registered, ...seller };
    this.undoSchedule();
    this.taxProfile.scheduled = { ...details, effectiveFrom, savedAt: this.now() };
    this.addTaxRow({ ...details, effectiveFrom });
    return { json: this.taxReply() };
  }

  /** แถวเดิมลบไม่ได้ จึงเพิ่มแถวของสถานะปัจจุบันทับวันที่ตั้งไว้ */
  undoSchedule(): void {
    const { scheduled, vatRegistered, taxId, legalName = null, address = null } = this.taxProfile;
    if (!scheduled) return;
    this.taxProfile.scheduled = null;
    const { effectiveFrom } = scheduled;
    this.addTaxRow({ effectiveFrom, vatRegistered, taxId, legalName, address });
  }

  private readonly nameReply = (): ShopName => ({
    name: this.shopName,
    vatRegistered: this.taxProfile.vatRegistered,
  });

  /** แก้ทับแถวร้านให้เครื่องดึงเหมือนเซิร์ฟเวอร์จริง */
  rename(name: string): void {
    this.shopName = name;
    if (this.me.owner?.shop) this.me.owner.shop.name = name;
    if (!this.shopData) return;
    const rev = this.shopData.to + 1;
    const shops = this.shopData.shops.map((shop) => ({ ...shop, rev, name }));
    this.shopData = { ...this.shopData, to: rev, shops };
  }

  /** เพิ่มแถวใหม่ให้เครื่องดึงเหมือนเซิร์ฟเวอร์จริง แถวเดิมยังอยู่ */
  changeTaxId(taxId: string | null): void {
    this.taxProfile = { ...this.taxProfile, taxId };
    this.addTaxRow({ taxId });
  }

  /** ส่งมาเฉพาะช่องที่แก้ */
  changeVatDetails(input: unknown): Reply {
    const change = JSON.parse(JSON.stringify(updateVatDetailsSchema.parse(input)));
    if (!this.taxProfile.vatRegistered) {
      return FakeApi.refuse(409, 'vat_not_registered', 'ร้านไม่ได้จด VAT แล้ว');
    }
    this.taxProfile = { ...this.taxProfile, ...change };
    this.addTaxRow(change);
    return { json: this.taxReply() };
  }

  private lastTaxRowMs = 0;
  private addTaxRow(change: Partial<PullResponse['taxProfiles'][number]>): void {
    const latest = this.shopData?.taxProfiles.at(-1);
    if (!this.shopData || !latest) return;
    const rev = this.shopData.to + 1;
    this.lastTaxRowMs = Math.max(Date.parse(this.now()), this.lastTaxRowMs + 1);
    const createdAt = new Date(this.lastTaxRowMs).toISOString();
    const added = { ...latest, id: id(++this.last), rev, createdAt, ...change };
    const taxProfiles = [...this.shopData.taxProfiles, added];
    this.shopData = { ...this.shopData, to: rev, taxProfiles };
  }

  private handleQuarantine({ path, query, body }: Call): Reply {
    if (!this.me.owner) return FakeApi.refuse(401, 'owner_required', 'กรุณาเข้าใช้ใหม่');
    const isRevoked = ({ item }: QuarantineDetail) => item.errorCode === 'device_revoked';
    const totals = (rows: QuarantineDetail[]) => {
      const bills = rows.filter(({ item }) => item.type === 'order.create');
      return {
        billCount: bills.length,
        otherCount: rows.length - bills.length,
        totalSatang: bills.reduce((total, { item }) => total + (item.totalSatang ?? 0), 0),
      };
    };
    if (path === 'GET /v1/sync/quarantine') {
      const deviceId = query.get('device_id');
      const revoked = Map.groupBy(this.quarantine.filter(isRevoked), (row) => row.deviceId);
      const shown = deviceId
        ? (revoked.get(deviceId) ?? [])
        : this.quarantine.filter((row) => !isRevoked(row));
      const start = shown.findIndex(({ item }) => item.id === query.get('cursor')) + 1;
      const items = shown.slice(start, start + 50).map(({ item }) => item);
      return {
        json: {
          ...totals(this.quarantine),
          revokedDevices: [...revoked].map(([id, rows]) => ({
            deviceId: id,
            label: rows[0]?.item.deviceLabel,
            ...totals(rows),
            lastId: rows[0]?.item.id,
          })),
          items,
          nextCursor: shown.length > start + 50 ? items.at(-1)?.id : null,
        },
      };
    }
    if (path.startsWith('POST')) {
      this.decisions.push(body);
      const reply = this.nextDecision;
      this.nextDecision = null;
      if (reply) return reply;
    }
    if (path.endsWith('/accept-revoked')) {
      const accepted = this.quarantine.filter((row) => row.deviceId === body.deviceId);
      this.quarantine = this.quarantine.filter((row) => !accepted.includes(row));
      return { json: { accepted: accepted.length, failed: 0, remaining: 0, released: 0 } };
    }
    const row = this.quarantine.find(({ item }) => path.includes(item.id));
    if (!row) return FakeApi.refuse(404, 'quarantine_not_found', 'ไม่พบรายการนี้');
    if (path.startsWith('GET')) return { json: row };
    this.quarantine = this.quarantine.filter((other) => other !== row);
    const status = body.action === 'dismiss' ? 'dismissed' : 'applied';
    return { json: { status, item: null, released: 0 } satisfies QuarantineResult };
  }

  /** ฐานข้อมูลถูกกู้ย้อน งานเหล่านี้จึงหายไปจากเซิร์ฟเวอร์ */
  lose(opIds: Iterable<string>): void {
    for (const opId of opIds) this.received.delete(opId);
    this.lastSeq = Math.max(0, ...[...this.received.values()].map(({ seq }) => seq));
  }

  /** ช่วงลำดับที่ไม่มี แบบเดียวกับ `findLostOperations` ของเซิร์ฟเวอร์ */
  private missingFrom({ deviceId, lastSavedOpId }: PushRequest): PushResponse['missing'] {
    if (!this.findsLost || !lastSavedOpId || this.received.has(lastSavedOpId)) return undefined;
    const known = [...this.received.values()]
      .filter(({ opId }) => this.senders.get(opId) === deviceId)
      .map(({ seq }) => seq)
      .sort((a, b) => a - b);
    const gaps = known.flatMap((seq, index) => {
      const from = (known[index - 1] ?? 0) + 1;
      return seq > from ? { from, to: seq - 1 } : [];
    });
    return [...gaps, { from: (known.at(-1) ?? 0) + 1, to: null }];
  }

  private receive(operation: PushedOperation): void {
    this.received.set(operation.opId, operation);
    this.lastSeq = Math.max(this.lastSeq, operation.seq);
    const { type, entityId, occurredAt, payload } = operation;
    if (type !== 'stock.move') return;
    const { staffId, ...move } = stockMoveSchema.parse(payload);
    this.moveStock({ ...move, id: entityId, occurredAt, staffId });
  }

  private moveStock(move: {
    id: string;
    kind: StockKind;
    productId: string;
    qtyMilli: number;
    occurredAt: string;
    staffId: string;
  }): void {
    const { id, kind, productId, qtyMilli, occurredAt, staffId } = move;
    if (this.movements.some((item) => item.id === id)) return;
    const before = this.onHand.get(productId) ?? 0;
    const deltaMilli = stockDelta(move) ?? qtyMilli - before;
    this.onHand.set(productId, before + deltaMilli);
    const staffName = this.staff.find((person) => person.id === staffId)?.name ?? null;
    const countedMilli = kind === 'count' ? qtyMilli : null;
    this.movements.unshift({
      ...{ id, productId, reason: kind, deltaMilli, countedMilli, staffName, occurredAt },
    });
  }

  /** `null` คือไม่ใช่เส้นทางของสต๊อก */
  private handleStock({ path, body }: Call): Reply | null {
    const productId = /^GET \/v1\/products\/([^/]+)\/stock-movements$/.exec(path)?.[1];
    if (productId) {
      const movements = this.movements.filter((item) => item.productId === productId);
      return { json: { onHandMilli: this.onHand.get(productId) ?? 0, movements } };
    }
    if (path !== 'POST /v1/stock-movements') return null;
    if (!this.me.owner) return FakeApi.refuse(401, 'owner_required', 'กรุณาเข้าใช้ใหม่');
    const move = createStockMovementSchema.parse(body);
    this.moveStock({ ...move, occurredAt: new Date().toISOString(), staffId: id(11) });
    const onHandMilli = this.onHand.get(move.productId);
    return { status: 201, json: { onHandMilli, superseded: false } };
  }

  static refuse(status: number, code: string, message: string): Reply {
    return { status, json: { code, message, requestId: 'req-1' } };
  }

  signInAs(method: 'otp' | 'pin', hasShop = true): void {
    this.me.owner = {
      method,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      // session บนเครื่องขายเป็นของร้านเดียวกับเครื่องเสมอ
      shop: hasShop ? { id: this.me.device?.shopId ?? id(90), name: this.shopName } : null,
      operator: this.membership.isOperator && !this.me.device,
    };
  }

  enrollDevice(registerId = id(1)): Reply {
    const deviceId = id(++this.last);
    this.registers = this.registers.map((register) =>
      register.id === registerId
        ? {
            ...register,
            device: {
              id: deviceId,
              label: 'Android Chrome',
              enrolledAt: new Date().toISOString(),
              lastSeenAt: new Date().toISOString(),
              pendingOps: 0,
            },
          }
        : register,
    );
    const { device: previous } = this.me;
    const { shopId } = this;
    if (previous?.status === 'revoked' && previous.shopId === shopId) {
      this.previousDeviceIds.push(previous.deviceId);
    } else this.previousDeviceIds.length = 0;
    this.me = { device: { status: 'active', shopId, deviceId, registerId }, owner: null };
    return { status: 201, json: { shopId, branchId: id(80), registerId, deviceId } };
  }

  private async profile(): Promise<DeviceProfile> {
    const register = this.registers.find((item) => item.device) ?? this.registers[0];
    if (!register) throw new Error('ไม่มีจุดคิดเงิน');
    return {
      shop: {
        id: this.shopId,
        name: this.shopName,
        businessType: this.businessType,
        discountCapBp: this.discountCapBp,
      },
      register: { id: register.id, branchId: id(80), code: register.code, name: register.name },
      device: { id: this.me.device?.deviceId ?? id(0), label: 'Android Chrome' },
      // จำนวนรอบน้อยเพื่อให้ชุดทดสอบเร็ว จำนวนรอบจริงอยู่ในข้อความ hash
      staff: await Promise.all(
        this.staff.map(async ({ pin, ...person }) => ({
          ...person,
          pinHash: await hashPin(pin, 1000),
        })),
      ),
    };
  }

  addCategory(name: string): string {
    const category = { id: id(++this.last), rev: ++this.rev, name };
    this.catalog.categories.push(category);
    return category.id;
  }

  addProduct(values: Partial<CatalogProduct> & Pick<CatalogProduct, 'name'>): CatalogProduct {
    const product = {
      ...createProductSchema.parse({ id: id(++this.last), priceSatang: 100, name: values.name }),
      onHandMilli: 0,
      ...values,
      rev: ++this.rev,
    };
    this.onHand.set(product.id, product.onHandMilli);
    this.catalog.products.push(product);
    return product;
  }

  /** ตัวเลือกเป็น `[ชื่อ, ราคาสตางค์]` ถ้าต้องเลือก ตัวแรกเป็นค่าตั้งต้น */
  addModifierGroup(
    name: string,
    options: readonly (readonly [string, number])[],
    { minSelect, maxSelect } = { minSelect: 1, maxSelect: 1 },
  ): CatalogModifierGroup {
    const values = createModifierGroupSchema.parse({
      id: id(++this.last),
      name,
      minSelect,
      maxSelect,
      modifiers: options.map(([name, priceSatang], index) => ({
        id: id(++this.last),
        name,
        priceSatang,
        isDefault: minSelect === 1 && index === 0,
        isAvailable: true,
      })),
    });
    const group = { ...values, rev: ++this.rev };
    this.catalog.modifierGroups.push(group);
    return group;
  }

  editModifierGroup(groupId: string, change: Partial<ModifierGroupValues>): CatalogModifierGroup {
    const group = this.catalog.modifierGroups.find((item) => item.id === groupId);
    if (!group) throw new Error('ไม่มีกลุ่ม');
    return Object.assign(group, change, { rev: ++this.rev });
  }

  archiveModifierGroup(groupId: string): void {
    this.catalog.modifierGroups = this.catalog.modifierGroups.filter(({ id }) => id !== groupId);
    for (const product of this.catalog.products) {
      product.modifierGroupIds = product.modifierGroupIds.filter((id) => id !== groupId);
    }
  }

  private handleModifierGroups({ path, body }: Call): Reply {
    const groups = this.catalog.modifierGroups;
    if (path.startsWith('POST')) {
      const values = createModifierGroupSchema.parse(body);
      const saved = groups.find((item) => item.id === values.id);
      if (saved) return { status: 201, json: saved };
      const added = { ...values, rev: ++this.rev };
      groups.push(added);
      return { status: 201, json: added };
    }
    const group = groups.find((item) => path.endsWith(item.id));
    if (!group) return FakeApi.refuse(404, 'modifier_group_not_found', 'กลุ่มตัวเลือกนี้เลิกใช้แล้ว');
    if (path.startsWith('GET')) return { json: group };
    const { rev, ...change } = updateModifierGroupSchema.parse(body);
    if (rev !== group.rev) return FakeApi.refuse(409, 'modifier_group_changed', 'มีคนแก้ก่อน');
    if ('archived' in change) {
      const uses = this.catalog.products.filter((item) => item.modifierGroupIds.includes(group.id));
      if (uses.length !== change.affectedProducts) {
        return FakeApi.refuse(
          409,
          'modifier_group_uses_changed',
          `ตอนนี้กลุ่มนี้ใช้กับ ${uses.length} เมนู`,
        );
      }
      this.archiveModifierGroup(group.id);
      return { json: group };
    }
    return { json: this.editModifierGroup(group.id, change) };
  }

  /** เหมือนมีคนแก้จากเครื่องอื่น */
  editProduct(productId: string, change: Partial<CatalogProduct>): CatalogProduct {
    const product = this.catalog.products.find((item) => item.id === productId);
    if (!product) throw new Error('ไม่มีสินค้า');
    return Object.assign(product, change, { rev: ++this.rev });
  }

  /** `null` คือไม่ใช่เส้นทางของสินค้า */
  private handleCatalog({ path, query, body }: Call): Reply | null {
    const { categories, products } = this.catalog;
    const target = path.split('/').at(-1);
    if (path === 'GET /v1/catalog') {
      const withStock = products.map((product) => ({
        ...product,
        onHandMilli: this.onHand.get(product.id) ?? 0,
      }));
      return { json: { ...this.catalog, products: withStock } };
    }
    if (path.includes(' /v1/modifier-groups'))
      return this.handleModifierGroups({ path, query, body });
    const groupIds = path.includes(' /v1/products') ? body.modifierGroupIds : [];
    if (
      Array.isArray(groupIds) &&
      groupIds.some((id) => !this.catalog.modifierGroups.some((group) => group.id === id))
    ) {
      return FakeApi.refuse(404, 'modifier_group_not_found', 'กลุ่มตัวเลือกนี้เลิกใช้แล้ว กรุณาเอาออก');
    }
    if (path === 'POST /v1/products') {
      const values = createProductSchema.parse(body);
      const holder = products.find(
        (item) =>
          item.id !== values.id && item.barcodes.some((code) => values.barcodes.includes(code)),
      );
      if (holder) return FakeApi.refuse(409, 'barcode_taken', `บาร์โค้ดใช้กับ “${holder.name}” อยู่แล้ว`);
      const saved = products.find((item) => item.id === values.id);
      return { status: 201, json: saved ?? this.addProduct(values) };
    }
    if (path === 'POST /v1/product-imports') {
      const batch = productImportSchema.parse(body);
      if (!this.imports.has(batch.id)) {
        for (const category of batch.categories) categories.push({ ...category, rev: ++this.rev });
        for (const group of batch.modifierGroups) {
          this.catalog.modifierGroups.push({ ...group, rev: ++this.rev });
        }
        for (const { openingMilli, ...values } of batch.products) {
          this.addProduct({ ...values, onHandMilli: openingMilli ?? 0 });
        }
        this.imports.set(batch.id, batch.products.length);
      }
      return { status: 201, json: { productCount: this.imports.get(batch.id) } };
    }
    if (path === 'POST /v1/categories') {
      const values = createCategorySchema.parse(body);
      const saved = categories.find((item) => item.id === values.id);
      if (saved) return { json: saved };
      const added = { ...values, rev: ++this.rev };
      categories.push(added);
      return { status: 201, json: added };
    }
    if (path === 'PUT /v1/categories/order') {
      const { ids } = categoryOrderSchema.parse(body);
      this.catalog.categories = categories.toSorted(
        (a, b) => ids.indexOf(a.id) - ids.indexOf(b.id),
      );
      return { json: { categories: this.catalog.categories } };
    }
    if (path.includes(' /v1/products/')) {
      const product = products.find((item) => item.id === target);
      if (!product) return FakeApi.refuse(404, 'product_not_found', 'สินค้านี้เลิกขายแล้ว');
      if (path.startsWith('GET')) return { json: product };
      const { rev, ...change } = updateProductSchema.parse(body);
      if (rev !== product.rev) {
        return FakeApi.refuse(409, 'product_changed', 'มีคนแก้สินค้านี้ก่อนคุณบันทึก');
      }
      if ('archived' in change) {
        this.catalog.products = products.filter((item) => item !== product);
        return { json: product };
      }
      return { json: this.editProduct(product.id, change as Partial<CatalogProduct>) };
    }
    if (path.startsWith('PATCH /v1/categories/')) {
      const category = categories.find((item) => item.id === target);
      if (!category) return FakeApi.refuse(404, 'category_not_found', 'หมวดนี้เลิกใช้แล้ว');
      const change = updateCategorySchema.parse(body);
      if (change.rev !== category.rev) {
        return FakeApi.refuse(409, 'category_changed', 'มีคนแก้หมวดก่อนคุณ');
      }
      if ('archived' in change) {
        this.catalog.categories = categories.filter((item) => item !== category);
        for (const item of products.filter(({ categoryId }) => categoryId === category.id)) {
          this.editProduct(item.id, { categoryId: null });
        }
        return { json: category };
      }
      return { json: Object.assign(category, { name: change.name, rev: ++this.rev }) };
    }
    return null;
  }

  addTable(name: string, zone: string | null = null): DiningTable {
    const table = { id: id(++this.last), rev: ++this.rev, zone, name };
    this.tables.push(table);
    return table;
  }

  /** `null` คือไม่ใช่เส้นทางของโต๊ะ กฎจริงทดสอบใน tests/image/tables.test.ts */
  private handleTables({ path, body }: Call): Reply | null {
    if (!path.includes(' /v1/tables')) return null;
    if (path.startsWith('POST')) {
      const { tables: sent } = createTablesSchema.parse(body);
      const savedOf = (id: string) => this.tables.find((known) => known.id === id);
      const isChanged = sent.some(({ id, zone }) => {
        const saved = savedOf(id);
        return saved && saved.zone !== zone;
      });
      if (isChanged) {
        return FakeApi.refuse(409, 'tables_already_added', 'เพิ่มโต๊ะชุดนี้ไปก่อนแล้ว');
      }
      const added = sent.filter(({ id }) => !savedOf(id));
      const taken = added.find(({ name }) => this.tables.some((table) => table.name === name));
      if (taken) return FakeApi.refuse(409, 'table_name_taken', `มี “${taken.name}” อยู่แล้ว`);
      this.tables.push(...added.map((table) => ({ ...table, rev: ++this.rev })));
    } else if (path.startsWith('PUT')) {
      const { ids } = tableOrderSchema.parse(body);
      this.tables = this.tables.toSorted((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    } else if (path.startsWith('PATCH')) {
      const table = this.tables.find((item) => item.id === path.split('/').at(-1));
      if (!table) return FakeApi.refuse(404, 'table_not_found', 'โต๊ะนี้เลิกใช้แล้ว');
      const change = updateTableSchema.parse(body);
      if (change.rev !== table.rev) {
        return FakeApi.refuse(409, 'table_changed', 'มีคนแก้โต๊ะก่อนคุณ');
      }
      if ('archived' in change) this.tables = this.tables.filter((item) => item !== table);
      else Object.assign(table, change, { rev: ++this.rev });
      return { json: table };
    }
    return { json: { tables: this.tables } };
  }

  private phoneReply(): OwnerPhone {
    return {
      phoneEnd: phoneEnd(this.phone),
      changedAt: this.phoneChangedAt,
      changeableAt: this.phoneChangedAt && this.restorableUntil(),
    };
  }

  /** `null` คือไม่ใช่เส้นทางของเบอร์เจ้าของ กฎจริงทดสอบใน tests/image/phone-change.test.ts */
  private handlePhone({ path, body }: Call): Reply | null {
    if (path === 'GET /v1/owner-id-card-name') return { json: { name: this.idCardName } };
    if (path === 'PUT /v1/owner-id-card-name') {
      if (this.me.owner?.method !== 'otp') {
        return FakeApi.refuse(403, 'otp_required', 'เรื่องนี้ต้องยืนยันด้วยรหัสทาง SMS');
      }
      this.idCardName = updateIdCardNameSchema.parse(body).name;
      return { json: { name: this.idCardName } };
    }
    if (path === 'GET /v1/owner-phone') return { json: this.phoneReply() };
    if (path === 'POST /v1/owner-phone/current-code') {
      return { json: { challengeId: id(++this.last) } };
    }
    if (!path.startsWith('POST /v1/owner-phone/')) return null;
    if (body.code !== smsCode) return FakeApi.refuse(400, 'otp_wrong', 'รหัสไม่ถูกต้อง');
    if (path.endsWith('/new-code')) {
      this.nextPhone = newPhoneCodeSchema.parse(body).phone;
      return { json: { challengeId: id(++this.last) } };
    }
    if (this.phone === this.nextPhone) {
      return FakeApi.refuse(400, 'otp_expired', 'รหัสนี้ใช้ไม่ได้แล้ว กรุณาขอรหัสใหม่');
    }
    this.changePhone(this.nextPhone);
    return { json: this.phoneReply() };
  }

  changePhone(phone: string): void {
    this.oldPhone = this.phone;
    this.phone = phone;
    this.phoneChangedAt = this.now();
  }

  private handleRecovery({ path, body }: Call): Reply | null {
    const reply = this.recovery.handle(path, body, this.me.owner);
    const { completed } = this.recovery;
    if (completed && path === 'POST /v1/recoveries/complete') {
      this.staff = this.staff.map((person) =>
        person.role === 'owner' ? { ...person, pin: completed.pin } : person,
      );
      this.signInAs('otp');
    }
    return reply;
  }

  private async handle({ path, query, body }: Call): Promise<Reply> {
    const ok: Reply = { json: { status: 'ok' } };
    const find = () => this.staff.find((person) => path.endsWith(person.id));
    switch (path) {
      case 'GET /v1/me':
        return { json: this.me };
      case 'GET /v1/device':
        return this.me.device?.status === 'active'
          ? { json: await this.profile() }
          : FakeApi.refuse(401, 'device_revoked', 'เครื่องนี้ถูกถอดออกจากร้านแล้ว');
      case 'GET /v1/orders': {
        const bill = this.bills.get(query.get('document_no') ?? '');
        if (!bill) return FakeApi.refuse(404, 'bill_not_found', 'ไม่พบบิลเลขนี้ในร้าน');
        return { json: { ...bill, serverTime: this.now() } };
      }
      case 'POST /v1/auth/otp':
        this.signInPhone = otpRequestSchema.parse(body).phone;
        return { json: { challengeId: id(++this.last) } };
      case 'POST /v1/auth/otp/verify':
        if (body.code !== smsCode) return FakeApi.refuse(400, 'otp_wrong', 'รหัสไม่ถูกต้อง');
        if (this.oldPhone === this.signInPhone && this.phoneChangedAt) {
          return {
            json: {
              status: 'phone_changed',
              changedAt: this.phoneChangedAt,
              restorableUntil: this.restorableUntil(),
              newPhoneEnd: phoneEnd(this.phone),
            },
          };
        }
        // ยืนยันเบอร์เดิมซ้ำยังได้ร้านเดิม
        this.signInAs('otp', this.me.device !== null || Boolean(this.me.owner?.shop));
        return ok;
      case 'POST /v1/auth/phone-restore':
        this.phone = this.signInPhone;
        this.oldPhone = null;
        this.phoneChangedAt = null;
        this.signInAs('otp');
        return ok;
      case 'POST /v1/auth/pin':
        if (!this.staff.some((person) => person.id === body.staffId && person.pin === body.pin)) {
          return FakeApi.refuse(400, 'pin_wrong', 'PIN ไม่ถูกต้อง');
        }
        this.signInAs('pin');
        return ok;
      case 'POST /v1/auth/logout':
        this.me.owner = null;
        return ok;
      case 'GET /v1/legal':
        return { json: this.legal.status() };
      case 'POST /v1/shops': {
        const refused = this.legal.accept(body.legalEdition);
        if (refused) return refused;
        this.shopName = String(body.name);
        this.idCardName = String(body.idCardName);
        this.createTaxProfile(body.vat);
        this.staff = [
          { id: id(11), name: String(body.ownerName), role: 'owner', pin: String(body.pin) },
        ];
        this.signInAs('otp');
        return { status: 201, json: { id: id(90), name: this.shopName } };
      }
      case 'POST /v1/devices/enroll':
        if (this.me.device?.status === 'active') {
          return FakeApi.refuse(409, 'device_enrolled', 'เครื่องนี้จับคู่อยู่แล้ว');
        }
        return 'code' in body && body.code !== pairingCode
          ? FakeApi.refuse(400, 'code_wrong', 'รหัสไม่ถูกต้องหรือหมดอายุ')
          : this.enrollDevice();
    }
    const recoveryReply = this.handleRecovery({ path, query, body });
    if (recoveryReply) return recoveryReply;
    const { device } = this.me;
    if (path.includes(' /v1/tickets')) {
      if (device?.status !== 'active') {
        return FakeApi.refuse(401, 'device_revoked', 'เครื่องนี้ถูกถอดออกจากร้านแล้ว');
      }
      const lastSaved = query.get('last_saved_op_id');
      if (this.findsLost && lastSaved && !this.received.has(lastSaved)) {
        return FakeApi.refuse(409, 'operations_lost', 'ระบบกำลังรับบิลเดิมกลับ');
      }
      const ticketReply = this.tickets.handle(path, query, body, this.station(device.deviceId));
      if (ticketReply) return ticketReply;
    }
    const stockReply = this.handleStock({ path, query, body });
    if (stockReply) return stockReply;
    if (!this.me.owner) return FakeApi.refuse(401, 'owner_required', 'กรุณาเข้าใช้ใหม่');
    const phoneReply = this.handlePhone({ path, query, body });
    if (phoneReply) return phoneReply;
    const legalReply = this.legal.handle(path, body, this.membership.isOperator);
    if (legalReply) return legalReply;
    const membershipReply = this.membership.handle(path, query, body);
    if (membershipReply) return membershipReply;
    const catalogReply = this.handleCatalog({ path, query, body });
    if (catalogReply) return catalogReply;
    const tablesReply = this.handleTables({ path, query, body });
    if (tablesReply) return tablesReply;
    if (path === 'GET /v1/registers') return { json: { registers: this.registers } };
    if (path === 'GET /v1/staff') {
      const archived = this.archivedStaff.map((person) => ({ ...person, archived: true }));
      const all = query.get('include_archived') === 'true';
      return { json: { staff: [...this.staff, ...(all ? archived : [])] } };
    }
    if (path.endsWith(' /v1/shop/settings')) {
      if (path.startsWith('PATCH')) Object.assign(this, updateShopSettingsSchema.parse(body));
      const { discountCapBp, businessType, usesQueue, usesTables, serviceChargeBp } = this;
      return {
        json: {
          discountCapBp,
          businessType,
          usesQueue,
          usesTables,
          serviceChargeBp,
        } satisfies ShopSettings,
      };
    }
    if (path === 'GET /v1/shop/setup') {
      const setup: ShopSetup = {
        businessType: this.businessType,
        productCount: this.catalog.products.length,
        hasDevice: this.registers.some(({ device }) => device !== null),
        hasPromptpay: this.promptpay !== null,
        hasTaxId: this.taxProfile.taxId !== null,
        staffCount: this.staff.length,
        hasSold: this.hasSold,
      };
      return { json: setup };
    }
    if (path === 'GET /v1/shop/promptpay') return { json: { promptpay: this.promptpay } };
    if (path === 'GET /v1/shop/name') return { json: this.nameReply() };
    if (path === 'GET /v1/shop/tax-profile') return { json: this.taxReply() };
    if (path === 'GET /v1/reports/sales') {
      this.reportQueries.push(Object.fromEntries(query));
      const report = this.salesReport?.(Object.fromEntries(query));
      return report ? { json: report } : FakeApi.refuse(404, 'not_found', path);
    }
    if (path === 'GET /v1/reports/export') {
      const { from = '', to = '' } = Object.fromEntries(query);
      this.exportQueries.push({ from, to });
      return { json: salesExport(from, to) };
    }
    if (path === 'GET /v1/reports/shifts') {
      this.reportQueries.push(Object.fromEntries(query));
      const list = this.shiftList?.(Object.fromEntries(query));
      return list ? { json: list } : FakeApi.refuse(404, 'not_found', path);
    }
    if (path.startsWith('GET /v1/reports/shifts/')) {
      const detail = this.shiftDetails.get(path.slice('GET /v1/reports/shifts/'.length));
      return detail ? { json: detail } : FakeApi.refuse(404, 'shift_not_found', 'ไม่พบกะนี้');
    }
    if (path === 'GET /v1/audit-logs') {
      this.auditQuery = Object.fromEntries(query);
      const start = this.auditLogs.findIndex((entry) => entry.id === query.get('cursor')) + 1;
      const entries = this.auditLogs.slice(start, start + 50);
      const more = this.auditLogs.length > start + 50;
      return { json: { entries, nextCursor: more ? entries.at(-1)?.id : null } };
    }
    if (path === 'POST /v1/staff') {
      const added = { id: id(++this.last), name: String(body.name), role: 'cashier' } as const;
      this.staff.push({ ...added, pin: String(body.pin) });
      return { status: 201, json: added };
    }
    const [, registerId] = /^PATCH \/v1\/registers\/([^/]+)$/.exec(path) ?? [];
    if (registerId) {
      const takesPayment = body.takesPayment === true;
      const others = this.registers.filter((register) => register.id !== registerId);
      if (!takesPayment && !others.some((register) => register.takesPayment)) {
        return FakeApi.refuse(409, 'last_paying_register', 'ร้านต้องมีจุดที่รับเงินได้อย่างน้อยหนึ่งจุด');
      }
      this.registers = this.registers.map((register) =>
        register.id === registerId ? { ...register, takesPayment } : register,
      );
      return { json: { status: 'ok' } };
    }
    const needsOtp =
      !path.startsWith('PATCH /v1/staff/') || (find()?.role === 'owner' && 'pin' in body);
    if (needsOtp && this.me.owner.method !== 'otp') {
      return FakeApi.refuse(403, 'otp_required', 'เรื่องนี้ต้องยืนยันด้วยรหัสทาง SMS');
    }
    if (path === 'PUT /v1/shop/promptpay') {
      this.promptpay = shopPromptpaySchema.parse(body).promptpay;
      return { json: { promptpay: this.promptpay } };
    }
    if (path === 'PUT /v1/shop/name') {
      this.rename(updateShopNameSchema.parse(body).name);
      return { json: this.nameReply() };
    }
    if (path === 'PUT /v1/shop/tax-profile') {
      this.changeTaxId(updateTaxProfileSchema.parse(body).taxId);
      return { json: this.taxReply() };
    }
    if (path === 'PATCH /v1/shop/vat-details') return this.changeVatDetails(body);
    if (path === 'PUT /v1/shop/vat-change') return this.scheduleVat(body);
    if (path === 'POST /v1/shop/vat-change/cancel') {
      this.undoSchedule();
      return { json: this.taxReply() };
    }
    const person = find();
    if (person) {
      if (body.archived) {
        this.staff = this.staff.filter((item) => item !== person);
        this.archivedStaff.push(person);
      }
      if (body.pin) person.pin = String(body.pin);
      return { json: person };
    }
    if (path === 'POST /v1/registers') {
      const code = String(this.registers.length + 1).padStart(2, '0');
      const added = {
        id: id(++this.last),
        code,
        name: String(body.name),
        takesPayment: true,
        device: null,
        previousDevices: [],
      };
      this.registers.push(added);
      return { status: 201, json: added };
    }
    if (path === 'POST /v1/devices/enrollment-codes') {
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      return { json: { code: pairingCode, expiresAt } };
    }
    if (path.endsWith('/revoke')) {
      this.registers = this.registers.map((register) => ({ ...register, device: null }));
      if (this.me.device) {
        // สิทธิ์เจ้าของบนเครื่องขายผูกกับเครื่อง จึงจบไปด้วย
        this.me.device.status = 'revoked';
        this.me.owner = null;
      }
      return ok;
    }
    return FakeApi.refuse(404, 'not_found', path);
  }
}
