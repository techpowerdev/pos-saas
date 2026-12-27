import {
  discountTotals,
  MoneyError,
  type Promptpay,
  tableLabel,
  tableServiceCharge,
} from '@pos/core';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  formatBaht,
  Icon,
  IconButton,
  ignoreRepeatTap,
  Notice,
  Snackbar,
  TextField,
  useKeyboardFrame,
  usePhone,
} from '../platform/index.ts';
import { OrderBar } from '../restaurant/index.ts';
import {
  type Cart,
  type CartLine,
  type CartModifier,
  type CartPayment,
  type CartTable,
  type ClosedBill,
  type DeviceDatabase,
  discardHeldBill,
  EMPTY_CART,
  type HeldBill,
  hasTicketItem,
  holdBill,
  type LocalErrorCode,
  leaveTable,
  MAX_HELD_BILLS,
  type NewOperation,
  newDiscard,
  piecesInCart,
  pollTicketsNow,
  readCartTable,
  readHeldBills,
  recallBill,
  SyncPill,
  saleTimeIso,
  sendRound,
  useHeldBills,
  useLocalStock,
  useMembership,
  usePayProblem,
  useShiftProblem,
  useSyncStatus,
  useWatchedTickets,
  waiveServiceCharge,
} from '../sync/index.ts';
import { BillPanel, type Snack, type Totals } from './bill-panel.tsx';
import { CameraPanel } from './camera-panel.tsx';
import { addToCart, quantityByProduct, removeLine, replaceLines, setQuantity } from './cart.ts';
import {
  type Catalog,
  findByBarcode,
  listProducts,
  type ModifierGroup,
  type Product,
} from './catalog.ts';
import { ClosedPage, type ReceiptView } from './closed-page.tsx';
import { type AskOwner, calculateCart, needsApproval, type Seller } from './discount.ts';
import { DiscountDialog } from './discount-dialog.tsx';
import { heldTotal, newHeldBill } from './held-bill.ts';
import { DiscardDialog, HeldBar, HeldBillsDialog, SwitchFailedDialog } from './held-bills.tsx';
import { MembershipLock, MembershipNotice } from './membership-limit.tsx';
import { MenuRows } from './menu-rows.tsx';
import { OfflineLock, OfflineNotice } from './offline-limit.tsx';
import { OptionsDialog } from './options-dialog.tsx';
import { PayProblemDialog, PayProblemNotice } from './pay-problem.tsx';
import { PaymentPage } from './payment-page.tsx';
import { ProductGrid } from './product-grid.tsx';
import styles from './sale.module.css';
import type { CameraMode } from './scan.ts';
import { lowOnHand, type OnHandByProduct, oversoldOnHand, oversoldText } from './stock.ts';
import { useBillSwitch } from './use-bill-switch.ts';
import { useCheckout } from './use-checkout.ts';
import { useSavedCart } from './use-saved-cart.ts';
import { useScanner } from './use-scanner.ts';
import { type TaxInfo, useVatRate } from './vat-rate.ts';
import { WeightDialog } from './weight-dialog.tsx';

export type SalePageProps = {
  catalog: Catalog;
  tax: TaxInfo;
  /** ร้านนี้ให้เลือกกลับบ้านหรือกินที่ร้าน */
  hasChannel: boolean;
  /** `null` คือร้านยังไม่ใช้พร้อมเพย์ */
  promptpay: Promptpay | null;
  /** บิลที่ทำค้างไว้ก่อนปิดแอป */
  savedCart: Cart;
  /** ยอดที่รับไว้ก่อนปิดแอป */
  savedPayments: readonly CartPayment[];
  /** เก็บบิลที่ทำอยู่ลงฐานนี้ */
  database: DeviceDatabase;
  /** แท็บอื่นขายแทนแล้ว บิลบนจอนี้จึงใช้ต่อไม่ได้ */
  onTabReplaced: () => void;
  seller: Seller;
  askOwner: AskOwner;
  /** ไปต่ออายุค่าสมาชิก คนขายต้องให้เจ้าของใส่ PIN ก่อน */
  onRenew: () => void;
  /** โต๊ะของบิลนี้ `null` คือบิลหน้าร้าน */
  table: CartTable | null;
  /** โต๊ะยังไม่เคยสั่ง ถ้าเครื่องเปิดบิลใหม่ไม่ได้ก็เปิดโต๊ะนี้ไม่ได้ */
  isNewTable: boolean;
  /** ไปหน้าโต๊ะ `null` คือร้านไม่ใช้โต๊ะ `message` บอกสิ่งที่เพิ่งทำ */
  onTables:
    | ((
        message: string | null,
        /** โต๊ะที่จะแยกบิลคนต่อไป */
        splitting?: { ticketId: string; tableName: string } | null,
      ) => void)
    | null;
  /** จำนวนคนที่หารเท่ากัน `null` คือไม่หาร */
  people: number | null;
};

/** จอกว้างเห็นสินค้ากับบิลพร้อมกัน ส่วนมือถือเห็นทีละส่วน หน้ารับเงินและปิดบิลแล้วเต็มจอเสมอ */
type View = 'products' | 'bill' | 'scan' | 'payment';
type Popup =
  | { name: 'weight'; product: Product; scanRejected: boolean }
  // เก็บกลุ่มตอนเปิดไว้ ข้อมูลร้านที่มาระหว่างเลือกจึงไม่เปลี่ยนชื่อและราคาที่เห็นอยู่
  | { name: 'options'; product: Product; groups: readonly ModifierGroup[]; scanRejected: boolean }
  /** `lineId` เป็น `null` คือลดทั้งบิล */
  | { name: 'discount'; lineId: number | null; scanRejected: boolean }
  /** หน้าใส่ PIN เจ้าของเปิดอยู่ก่อนรับเงิน */
  | { name: 'approval' }
  | { name: 'held' }
  /** `operation` สร้างตอนเปิดหน้าต่าง ลองลบซ้ำจึงได้ประวัติเดียว */
  | { name: 'discard'; bill: HeldBill; totalSatang: number; operation: NewOperation }
  | { name: 'unknown-code'; code: string };

type Lines = readonly CartLine[];
type Sale = {
  cart: Cart;
  message: string | null;
  beforeRemove: Cart | null;
  /** สินค้าที่เพิ่งใส่บิล แถวของมันอาจอยู่นอกจอ จึงเตือนขายเกินในแถบข้อความด้วย */
  lastAdded: Product | null;
  /** บิลที่เพิ่งพัก ย้อนกลับคือเรียกบิลนี้กลับมา หายเมื่อเริ่มบิลใหม่ */
  justHeld?: string;
};

const NO_PRODUCTS: OnHandByProduct = new Map();

const PAYING_TABLE_TEXT = 'กำลังคิดเงิน สแกนเพิ่มไม่ได้ กลับไปหน้าโต๊ะแล้วกดสั่งเพิ่ม';
const DEVICE_CHANGED_TEXT = 'เครื่องนี้ถูกเปลี่ยนการจับคู่แล้ว บิลนี้จึงเก็บต่อไม่ได้ โหลดหน้านี้ใหม่';

/** `null` คือไม่ต้องบอกอะไร */
function saveWarning(problem: LocalErrorCode | null): string | null {
  if (!problem) return null;
  if (problem === 'device_replaced' || problem === 'not_enrolled') return DEVICE_CHANGED_TEXT;
  const advice = problem === 'storage_full' ? ' ลบไฟล์ที่ไม่ใช้เพื่อเพิ่มที่ว่างในเครื่อง' : '';
  return `เก็บบิลนี้ลงเครื่องไม่ได้ ขายต่อได้ แต่ถ้าปิดแอปตอนนี้รายการจะหาย${advice}`;
}

export function SalePage(props: SalePageProps) {
  const { catalog, tax, hasChannel, promptpay, savedCart, savedPayments } = props;
  const { database, seller, askOwner, onRenew, onTabReplaced } = props;
  const { table, isNewTable, onTables } = props;
  const isPayingTable = table?.mode === 'pay';
  const [sale, setSale] = useState<Sale>({
    cart: savedCart,
    message: null,
    beforeRemove: null,
    lastAdded: null,
  });
  const [view, setView] = useState<View>(
    savedPayments.length > 0 ? 'payment' : isPayingTable ? 'bill' : 'products',
  );
  const [people, setPeople] = useState(props.people);
  const [closed, setClosed] = useState<ClosedBill | null>(null);
  const [receipt, setReceipt] = useState<ReceiptView>('closed');
  const [scannedInPayment, setScannedInPayment] = useState(false);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  /** สั่งเข้าโต๊ะบนมือถือ ปุ่มที่ใช้ทุกรอบอยู่ล่างจอ */
  const isOneHand = usePhone() && table?.mode === 'order';
  const [isSearching, setIsSearching] = useState(false);
  const keyboardFrame = useKeyboardFrame(isOneHand && isSearching && view === 'products');

  const billSwitch = useBillSwitch(database, onTabReplaced);
  const { isRunningNow } = billSwitch;
  const heldBills = useHeldBills(database);
  /** ระหว่างพักหรือเรียกบิล บิลบนจอกำลังจะถูกแทน การแก้ตอนนี้จะหาย จึงไม่รับ */
  const updateSale = useCallback(
    (update: Sale | ((now: Sale) => Sale)) => {
      if (!isRunningNow()) setSale(update);
    },
    [isRunningNow],
  );

  const { cart } = sale;
  const { lines, channel, discount } = cart;
  const warningText = saveWarning(useSavedCart(database, cart, savedCart, onTabReplaced));
  const status = useSyncStatus(database);
  const hasShiftProblem = useShiftProblem(database);
  // เครื่องอื่นสั่งเพิ่มหรือคิดเงินแทนได้ระหว่างที่ลูกค้าจ่าย
  useWatchedTickets(isPayingTable);
  const payProblem = usePayProblem(database);
  const membership = useMembership(database);
  const isOffline = status?.offline.level === 'blocked';
  const isBlocked = isOffline || membership?.status === 'blocked';
  // บิลที่ทำค้างปิดได้ และรายการสุดท้ายที่เพิ่งลบยังย้อนกลับได้
  const isLocked =
    isBlocked && lines.length === 0 && !sale.beforeRemove && (!table || isNewTable) && !closed;
  const vatRateBp = useVatRate(tax);
  const [isWaived, setIsWaived] = useState(table?.isServiceChargeWaived === true);
  const rateBp = (isPayingTable && table?.serviceChargeBp) || 0;
  const serviceCharge = useMemo(
    () => tableServiceCharge({ rateBp, vatRateBp, isWaived }, lines),
    [rateBp, vatRateBp, isWaived, lines],
  );
  const { serviceChargeBp } = serviceCharge;
  const totals = useMemo((): Totals => {
    if (lines.length === 0) return { status: 'empty' };
    if (vatRateBp === undefined) return { status: 'failed', reason: 'no-vat-rate' };
    try {
      return { status: 'ok', bill: calculateCart({ lines, discount }, vatRateBp, serviceChargeBp) };
    } catch (error) {
      // บิลที่เก็บไว้อาจมาจากแอปรุ่นที่ใหม่กว่า ถ้าปล่อยให้ล้ม หน้าขายจะเปิดไม่ได้อีกเลย
      if (error instanceof MoneyError) {
        return {
          status: 'failed',
          reason: error.field === 'discount' ? 'bad-discount' : 'bad-line',
        };
      }
      throw error;
    }
  }, [lines, discount, vatRateBp, serviceChargeBp]);
  const isApprovalMissing = totals.status === 'ok' && needsApproval(cart, totals.bill, seller);
  const quantities = useMemo(() => quantityByProduct(lines), [lines]);
  const stock = useLocalStock(database);
  const lowStock = useMemo(
    () => (stock ? lowOnHand(catalog.products, stock) : NO_PRODUCTS),
    [catalog, stock],
  );
  const oversold = useMemo(
    () => (stock ? oversoldOnHand(lines, catalog.byId, stock) : NO_PRODUCTS),
    [lines, catalog, stock],
  );
  // ให้ตัวอักษรที่พิมพ์ขึ้นก่อน แล้วค่อยกรองสินค้า
  const wanted = useDeferredValue(query.trim());
  const products = useMemo(
    () => listProducts(catalog, category, wanted),
    [catalog, category, wanted],
  );
  const selectedCategory = wanted ? null : category;

  /** ข้อความเดิมหายเมื่อบิลเปลี่ยน การย้อนกลับจึงคืนบิลก่อนลบได้ตรง ๆ โดยไม่ทับของที่เพิ่มทีหลัง */
  const change = useCallback(
    (update: (lines: Lines) => Lines) =>
      updateSale((now) => ({
        cart: replaceLines(now.cart, update(now.cart.lines)),
        message: null,
        beforeRemove: null,
        lastAdded: null,
      })),
    [updateSale],
  );
  const add = useCallback(
    (
      product: Product,
      qtyMilli: number,
      { modifiers, message = null }: { modifiers?: CartModifier[]; message?: string | null } = {},
    ) =>
      updateSale(({ cart }) => ({
        cart: replaceLines(cart, addToCart(cart.lines, product, qtyMilli, modifiers)),
        message,
        beforeRemove: null,
        lastAdded: product,
      })),
    [updateSale],
  );
  const say = (message: string) =>
    updateSale((now) => ({ cart: now.cart, message, beforeRemove: null, lastAdded: null }));
  const undo = () =>
    updateSale((now) =>
      now.beforeRemove
        ? { cart: now.beforeRemove, message: null, beforeRemove: null, lastAdded: null }
        : now,
    );

  // แท็บอื่นขายแทนแล้ว หน้าใส่ PIN ของบิลนี้ต้องปิดตาม
  const asking = useRef<AbortController | null>(null);
  useEffect(() => () => asking.current?.abort(), []);
  /** ได้บิลที่มีการอนุมัติของเจ้าของ หรือบิลเดิมถ้าไม่ต้องขอ `null` คือไม่อนุมัติ */
  const approve = async (wanted: Cart): Promise<Cart | null> => {
    if (vatRateBp === undefined) return null;
    const bill = calculateCart(wanted, vatRateBp);
    if (!needsApproval(wanted, bill, seller)) return wanted;
    const totals = discountTotals(bill);
    asking.current?.abort();
    asking.current = new AbortController();
    const approval = await askOwner({
      title: `ส่วนลดรวมของบิลนี้ จาก ${formatBaht(totals.grossSatang)} เหลือ ${formatBaht(bill.totalSatang)}`,
      amountSatang: totals.discountSatang,
      touchOnly: true,
      signal: asking.current.signal,
    });
    return approval && { ...wanted, approval: { ...totals, ...approval } };
  };
  const applyDiscount = async (wanted: Cart) => {
    const approved = await approve(wanted);
    if (!approved) return;
    setPopup(null);
    updateSale({ cart: approved, message: null, beforeRemove: null, lastAdded: null });
  };
  /** ใช้ทั้งก่อนเข้าหน้ารับเงินและตอนปิดบิล เพราะเพดานหรือคนขายเปลี่ยนได้ระหว่างนั้น */
  const approveCart = async (wanted: Cart): Promise<Cart | null> => {
    if (!isApprovalMissing) return wanted;
    setPopup({ name: 'approval' });
    const approved = await approve(wanted);
    if (approved) updateSale((now) => ({ ...now, cart: approved }));
    setPopup(null);
    return approved;
  };
  const startPayment = async () => {
    // บิลที่กำลังถูกพักหรือสลับ ต้องไม่ถูกรับเงิน
    if (isRunningNow() || !(await approveCart(cart))) return;
    setScannedInPayment(false);
    setView('payment');
  };
  const checkout = useCheckout({
    database,
    cart,
    table,
    bill: totals.status === 'ok' ? totals.bill : null,
    seller,
    savedPayments,
    approve: approveCart,
    onClosed: (bill) => {
      setSale({ cart: EMPTY_CART, message: null, beforeRemove: null, lastAdded: null });
      setClosed(bill);
      setView('products');
    },
    onTabReplaced,
  });

  const showCart = (cart: Cart, message: string | null, justHeld?: string) => {
    setSale({ cart, message, beforeRemove: null, lastAdded: null, ...(justHeld && { justHeld }) });
    setPopup(null);
    setView('products');
  };
  const hold = () => {
    if (heldBills && heldBills.length >= MAX_HELD_BILLS) {
      return say(`พักได้ไม่เกิน ${MAX_HELD_BILLS} บิล ขายต่อหรือลบบิลเก่าก่อน`);
    }
    const bill = newHeldBill(cart);
    const total = heldTotal(bill);
    void billSwitch.run({
      name: 'hold',
      work: () => holdBill(database, bill),
      isDone: async () => (await readHeldBills(database)).some(({ id }) => id === bill.id),
      onDone: (next) =>
        showCart(next, `พักบิล ${total === null ? '' : `${formatBaht(total)} `}แล้ว`, bill.id),
    });
  };
  const recall = (id: string) => {
    const current = lines.length > 0 ? newHeldBill(cart) : null;
    void billSwitch.run({
      name: 'recall',
      work: () => recallBill(database, id, current),
      isDone: async () => (await readHeldBills(database)).every((bill) => bill.id !== id),
      onDone: (next) => showCart(next, current ? 'พักบิลที่ทำอยู่แทนแล้ว' : null),
    });
  };
  const discard = ({ bill, totalSatang, operation }: Popup & { name: 'discard' }) => {
    void billSwitch.run({
      name: 'discard',
      work: () => discardHeldBill(database, operation),
      isDone: async () => (await readHeldBills(database)).every(({ id }) => id !== bill.id),
      onDone: () => {
        setPopup(heldBills?.some(({ id }) => id !== bill.id) ? { name: 'held' } : null);
        setSale((now) => ({
          cart: now.cart,
          message: `ลบบิลที่พักไว้ ${formatBaht(totalSatang)} แล้ว`,
          beforeRemove: null,
          lastAdded: null,
        }));
      },
    });
  };

  const leave = () => {
    if (!table) return onTables?.(null);
    void billSwitch.run({
      name: 'leave',
      work: () => leaveTable(database, table, cart),
      isDone: async () => (await readCartTable(database))?.ticketId !== table.ticketId,
      onDone: () => {
        // เลิกจองคิดเงิน เครื่องอื่นจึงสั่งต่อได้ทันที
        if (isPayingTable) void pollTicketsNow();
        onTables?.(null);
      },
    });
  };
  const changeWaived = (wanted: boolean) => {
    if (!table) return;
    void billSwitch.run({
      name: 'service-charge',
      work: () => waiveServiceCharge(database, table, wanted),
      isDone: async () => {
        const saved = await readCartTable(database);
        return (
          saved?.ticketId === table.ticketId && (saved.isServiceChargeWaived === true) === wanted
        );
      },
      onDone: () => setIsWaived(wanted),
    });
  };
  const send = () => {
    if (!table) return;
    const orderedAt = saleTimeIso();
    const roundId = crypto.randomUUID();
    const items = lines.map((line, position) => ({
      id: crypto.randomUUID(),
      ...{ ticketId: table.ticketId, roundId, position, orderedBy: seller.id, orderedAt, line },
    }));
    const [first] = items;
    if (!first) return;
    void billSwitch.run({
      name: 'send',
      work: () => sendRound(database, { table, items }),
      isDone: () => hasTicketItem(database, first.id),
      onDone: (tableName) => onTables?.(`สั่งเข้า${tableLabel(tableName)} แล้ว`),
    });
  };

  const pick = useCallback(
    (product: Product) => {
      if (product.sellBy === 'weight') {
        return setPopup({ name: 'weight', product, scanRejected: false });
      }
      const groups = catalog.modifierGroups.get(product.id);
      if (groups) return setPopup({ name: 'options', product, groups, scanRejected: false });
      add(product, 1000);
    },
    [catalog, add],
  );

  const remove = (line: CartLine) =>
    updateSale((now) => ({
      cart: replaceLines(now.cart, removeLine(now.cart.lines, line.id)),
      message: `ลบ ${line.name} แล้ว`,
      beforeRemove: now.cart,
      lastAdded: null,
    }));
  /** ลดหนึ่งชิ้นจากแถวเมนู `null` คือต้องไปเลือกแถวในรอบนี้เอง */
  const less = useCallback(
    (lineId: number | null) => {
      if (lineId === null) return setView('bill');
      updateSale((now) => {
        const line = now.cart.lines.find(({ id }) => id === lineId);
        if (!line) return now;
        const isLast = line.qtyMilli <= 1000;
        const next = isLast
          ? removeLine(now.cart.lines, lineId)
          : setQuantity(now.cart.lines, lineId, line.qtyMilli - 1000);
        return {
          cart: replaceLines(now.cart, next),
          message: isLast ? `ลบ ${line.name} แล้ว` : null,
          beforeRemove: isLast ? now.cart : null,
          lastAdded: null,
        };
      });
    },
    [updateSale],
  );

  /** สแกนระหว่างนี้จะทิ้งค่าที่ใส่ไว้ จึงไม่รับ */
  const isFilling =
    popup?.name === 'weight' || popup?.name === 'options' || popup?.name === 'discount';
  const isApproving = popup?.name === 'approval';
  /** กำลังเปลี่ยนบิล หรือมีเรื่องที่ต้องตอบก่อน */
  const isDeciding =
    popup?.name === 'discard' || billSwitch.failure !== null || billSwitch.isRunning;
  /** `null` คือลดทั้งบิล `undefined` คือแถวนั้นไม่อยู่ในบิลแล้ว */
  const discountedLine =
    popup?.name === 'discount' && popup.lineId !== null
      ? lines.find(({ id }) => id === popup.lineId)
      : null;
  const scan = (code: string) => {
    if (isLocked || isApproving || isDeciding) return;
    if (view === 'payment') return setScannedInPayment(true);
    if (isFilling) return setPopup({ ...popup, scanRejected: true });
    if (receipt !== 'closed') return setReceipt('scanned');
    if (isPayingTable) return closed ? undefined : say(PAYING_TABLE_TEXT);
    // เริ่มบิลใหม่เลย คนขายยังต้องเห็นเงินทอนของบิลก่อน
    const change = closed ? `บิลก่อนทอน ${formatBaht(closed.changeSatang)} ` : '';
    setClosed(null);
    const product = findByBarcode(catalog, code);
    if (change) say(change.trim());
    if (!product) return setPopup({ name: 'unknown-code', code });
    setPopup(null);
    if (!product.isAvailable) return say(`${change}${product.name} หมดชั่วคราว ไม่ได้ใส่บิล`);
    if (product.sellBy === 'weight' || catalog.modifierGroups.has(product.id)) return pick(product);
    add(product, 1000, { message: `${change}สแกนแล้ว: ${product.name}` });
  };
  const askToScanAgain = () => {
    if (isLocked || isApproving || isDeciding || closed) return;
    if (view === 'payment') return setScannedInPayment(true);
    if (isFilling) return setPopup({ ...popup, scanRejected: true });
    if (isPayingTable) return say(PAYING_TABLE_TEXT);
    setPopup(null);
    // บิลไม่เปลี่ยน รายการที่เพิ่งลบจึงยังย้อนกลับได้
    updateSale((now) => ({
      ...now,
      message: 'อ่านบาร์โค้ดไม่ครบ ไม่ได้ใส่บิล สแกนอีกครั้ง',
      lastAdded: null,
    }));
  };
  useScanner({ onScan: scan, onIncomplete: askToScanAgain });
  let cameraMode: CameraMode = 'normal';
  if (popup) cameraMode = isFilling || isApproving ? 'paused' : 'after-current';
  if (isDeciding) cameraMode = 'paused';

  const clearSearch = () => {
    setQuery('');
    search.current?.focus();
  };
  const searchByName = () => {
    setPopup(null);
    setIsSearching(true);
    setView('products');
    // รอให้หน้าต่างปิดก่อน เพราะเบราว์เซอร์คืนโฟกัสให้ปุ่มเดิม
    requestAnimationFrame(clearSearch);
  };

  const { lastAdded } = sale;
  const lastOnHand = lastAdded ? oversold.get(lastAdded.id) : undefined;
  let { message } = sale;
  if (lastAdded && lastOnHand !== undefined) {
    const warning = oversoldText(lastOnHand);
    // ตอนแตะเอาคำเตือนขึ้นก่อน เพราะมือถือแสดงบรรทัดเดียวและตัดท้ายชื่อที่ยาว
    message = message ? `${message} ${warning}` : `${warning}: ${lastAdded.name}`;
  }
  const { justHeld } = sale;
  let onUndo = sale.beforeRemove ? undo : null;
  if (justHeld) onUndo = () => recall(justHeld);
  const snack: Snack | null = message === null ? null : { message, ...(onUndo && { onUndo }) };
  // อยู่ตั้งแต่บิลว่าง ถ้าเพิ่งโผล่มาตอนใส่ชิ้นแรก การแตะสินค้ารัว ๆ จะไปโดนปุ่มนี้
  const openBill = (
    <div className={`${styles.wideButton} ${styles.openBill} ${styles.phoneOnly}`}>
      <Button
        variant="next"
        disabled={lines.length === 0}
        onClick={({ nativeEvent }) => {
          // ปุ่มรับเงินขึ้นมาแทนที่ปุ่มนี้
          ignoreRepeatTap(nativeEvent);
          setView('bill');
        }}
      >
        <span>
          {isOneHand ? `ดูรอบนี้ ${piecesInCart(lines)}` : `ดูบิล ${piecesInCart(lines)} รายการ`}
        </span>
        {totals.status === 'ok' && (
          <span className={styles.total}>{formatBaht(totals.bill.totalSatang)}</span>
        )}
      </Button>
    </div>
  );
  const warning = warningText && <Notice tone="error">{warningText}</Notice>;
  const phoneSnack = (
    <div
      className={`${styles.phoneOnly} ${styles.phoneSnack}`}
      data-one-line={lastAdded && sale.message === null ? '' : undefined}
    >
      {warning}
      <Snackbar message={snack?.message ?? null} onUndo={snack?.onUndo} />
    </div>
  );

  const isPartlyPaid = checkout.payments.length > 0;
  const problem = !isPayingTable || closed ? null : payProblem;
  const problemDialog = problem && !isPartlyPaid && !checkout.isBusy && !checkout.isUncertain && (
    <PayProblemDialog
      problem={problem}
      tableName={table?.tableName ?? ''}
      isBusy={billSwitch.isRunning}
      onLeave={leave}
    />
  );

  const heldBar = !table && <HeldBar bills={heldBills} onOpen={() => setPopup({ name: 'held' })} />;
  const heldDialogs = (
    <>
      {popup?.name === 'held' && heldBills && (
        <HeldBillsDialog
          bills={heldBills}
          hasCart={lines.length > 0}
          isBusy={billSwitch.isRunning}
          onRecall={({ id }) => recall(id)}
          onDiscard={(bill, totalSatang) => {
            const operation = newDiscard(bill.id, saleTimeIso(), {
              staffId: seller.id,
              itemCount: piecesInCart(bill.lines),
              totalSatang,
            });
            setPopup({ name: 'discard', bill, totalSatang, operation });
          }}
          onClose={() => setPopup(null)}
        />
      )}
      {popup?.name === 'discard' && (
        <DiscardDialog
          bill={popup.bill}
          totalSatang={popup.totalSatang}
          isBusy={billSwitch.isRunning}
          onConfirm={() => discard(popup)}
          onClose={() => {
            if (!isRunningNow()) setPopup({ name: 'held' });
          }}
        />
      )}
      {billSwitch.failure && (
        <SwitchFailedDialog
          failure={billSwitch.failure}
          isBusy={billSwitch.isRunning}
          onClose={billSwitch.closeFailure}
        />
      )}
    </>
  );

  const placeBar = onTables && (
    <div className={styles.placeBar}>
      <Button
        size="small"
        disabled={billSwitch.isRunning}
        onClick={({ nativeEvent }) => {
          // โต๊ะขึ้นมาแทนที่ปุ่มนี้
          ignoreRepeatTap(nativeEvent);
          leave();
        }}
      >
        <Icon name="back" size={20} />
        หน้าโต๊ะ
      </Button>
      <strong>{table ? tableLabel(table.tableName) : 'ขายหน้าร้าน'}</strong>
      {table && <span>{table.isSplit ? 'แยกบิล' : isPayingTable ? 'คิดเงิน' : 'กำลังสั่ง'}</span>}
    </div>
  );

  const searchField = (
    <TextField
      ref={search}
      label="ค้นหาสินค้า"
      hideLabel
      icon="search"
      placeholder="ค้นหาสินค้า"
      enterKeyHint="search"
      autoComplete="off"
      value={query}
      onChange={(event) => setQuery(event.target.value)}
    />
  );
  const scanButton = <IconButton icon="scan" label="สแกนด้วยกล้อง" onClick={() => setView('scan')} />;
  const categories = catalog.categories.length > 0 && (
    <fieldset className={styles.categories}>
      <legend className={styles.srOnly}>หมวดสินค้า</legend>
      {[{ id: null, name: 'ทั้งหมด' }, ...catalog.categories].map(({ id, name }) => (
        <button
          key={id ?? 'all'}
          type="button"
          className={styles.category}
          aria-pressed={selectedCategory === id}
          onClick={() => {
            setCategory(id);
            setQuery('');
          }}
        >
          {name}
        </button>
      ))}
    </fieldset>
  );
  const openSearch = () => {
    setIsSearching(true);
    // ช่องค้นหาเพิ่งขึ้นมาแทนแถบหมวด
    requestAnimationFrame(() => search.current?.focus());
  };
  const toTables = (
    <IconButton
      icon="back"
      label="หน้าโต๊ะ"
      disabled={billSwitch.isRunning}
      onClick={({ nativeEvent }) => {
        // โต๊ะขึ้นมาแทนที่ปุ่มนี้
        ignoreRepeatTap(nativeEvent);
        leave();
      }}
    />
  );
  const menu = (
    <section className={styles.products} aria-label="สินค้า" data-one-hand="">
      <MenuRows
        key={`${selectedCategory}/${wanted}`}
        products={products}
        modifierGroups={catalog.modifierGroups}
        lines={lines}
        lowStock={lowStock}
        onPick={pick}
        onLess={less}
        onClearSearch={wanted ? clearSearch : null}
      />
      {phoneSnack}
      <div className={styles.tools}>
        {isSearching ? (
          <>
            <div className={styles.search}>{searchField}</div>
            {scanButton}
            <IconButton
              icon="close"
              label="ปิดค้นหา"
              onClick={() => {
                setIsSearching(false);
                setQuery('');
                requestAnimationFrame(() => searchButton.current?.focus());
              }}
            />
          </>
        ) : (
          <>
            {categories || <div className={styles.search} />}
            <IconButton ref={searchButton} icon="search" label="ค้นหาสินค้า" onClick={openSearch} />
          </>
        )}
      </div>
      <div className={styles.nextRow}>
        {toTables}
        {openBill}
      </div>
    </section>
  );

  if (closed) {
    return (
      <ClosedPage
        database={database}
        closed={closed}
        receipt={receipt}
        onReceipt={setReceipt}
        onSplitNext={
          table?.isSplit && closed.left
            ? () => onTables?.(null, { ticketId: table.ticketId, tableName: table.tableName })
            : null
        }
        onNext={() => (table ? onTables?.(null) : setClosed(null))}
      />
    );
  }
  if (isLocked) {
    return (
      <>
        {placeBar}
        {/* เครื่องที่ไม่ได้ต่อเน็ตนานอาจยังไม่รู้ว่าร้านต่ออายุแล้ว จึงให้ต่อเน็ตก่อน */}
        {status && isOffline && <OfflineLock status={status}>{heldBar}</OfflineLock>}
        {membership && !isOffline && (
          <MembershipLock membership={membership} role={seller.role} onRenew={onRenew}>
            {heldBar}
          </MembershipLock>
        )}
        {heldDialogs}
      </>
    );
  }
  if (view === 'payment') {
    return (
      <>
        <PaymentPage
          lines={lines}
          bill={totals.status === 'ok' ? totals.bill : null}
          checkout={checkout}
          promptpay={promptpay}
          people={people}
          canShare={isPayingTable && !table?.isSplit}
          onPeople={setPeople}
          scanRejected={scannedInPayment}
          warning={
            <>
              {warning}
              {problem && isPartlyPaid && <PayProblemNotice problem={problem} />}
            </>
          }
          onBack={() => setView('bill')}
        />
        {problemDialog}
        {/* ออกจากหน้ารับเงินไม่สำเร็จต้องบอกที่นี่ด้วย */}
        {problem && heldDialogs}
      </>
    );
  }
  return (
    <div className={styles.frame} data-one-hand={isOneHand ? '' : undefined} style={keyboardFrame}>
      {isOneHand && table ? (
        <OrderBar
          title={tableLabel(table.tableName)}
          detail={view === 'bill' ? 'ทวนก่อนสั่ง' : 'กำลังสั่ง'}
          syncPill={<SyncPill database={database} />}
        />
      ) : (
        placeBar
      )}
      {status && status.offline.level !== 'ok' && <OfflineNotice status={status} />}
      {membership && !isOffline && (
        <MembershipNotice membership={membership} role={seller.role} onRenew={onRenew} />
      )}
      {hasShiftProblem && (
        <div className={styles.offline}>
          <Notice tone="error">
            <strong>การเปิดกะนี้ยังตรวจไม่ผ่าน</strong> บิลในกะนี้ยังไม่นับเป็นยอดขาย ให้เจ้าของดูที่ "บิลที่ต้องตรวจ"
            หรือปิดกะแล้วเปิดกะใหม่
          </Notice>
        </div>
      )}
      <div className={styles.sale} data-view={view} data-paying={isPayingTable ? '' : undefined}>
        {isPayingTable ? null : view === 'scan' ? (
          <section className={styles.scan} aria-label="สแกนด้วยกล้อง">
            {!isOneHand && (
              <div>
                <Button onClick={() => setView('products')}>
                  <Icon name="back" />
                  กลับหน้าขาย
                </Button>
              </div>
            )}
            <CameraPanel mode={cameraMode} onCode={scan} />
            {phoneSnack}
            {isOneHand ? (
              <div className={styles.nextRow}>
                <IconButton
                  icon="back"
                  label="กลับไปเลือกเมนู"
                  onClick={({ nativeEvent }) => {
                    // ปุ่มกลับหน้าโต๊ะขึ้นมาแทนที่ปุ่มนี้
                    ignoreRepeatTap(nativeEvent);
                    setView('products');
                  }}
                />
                {openBill}
              </div>
            ) : (
              openBill
            )}
          </section>
        ) : isOneHand ? (
          menu
        ) : (
          <section className={styles.products} aria-label="สินค้า">
            <div className={styles.tools}>
              <div className={styles.search}>{searchField}</div>
              {scanButton}
            </div>
            {heldBar}
            {categories}
            <ProductGrid
              key={`${selectedCategory}/${wanted}`}
              products={products}
              quantities={quantities}
              lowStock={lowStock}
              onPick={pick}
              onClearSearch={wanted ? clearSearch : null}
            />
            {phoneSnack}
            {openBill}
          </section>
        )}
        <BillPanel
          table={table}
          lines={lines}
          channel={hasChannel && !table ? channel : null}
          totals={totals}
          oversold={oversold}
          snack={snack}
          warning={warning}
          isOneHand={isOneHand}
          onBack={() => setView('products')}
          onChannel={(next) =>
            updateSale((now) => ({
              ...now,
              cart: { ...now.cart, channel: next },
              beforeRemove: null,
            }))
          }
          onQuantity={(id, qtyMilli) => change((now) => setQuantity(now, id, qtyMilli))}
          onRemove={remove}
          discount={discount}
          isApprovalMissing={isApprovalMissing}
          onDiscount={(line) =>
            setPopup({ name: 'discount', lineId: line?.id ?? null, scanRejected: false })
          }
          onClearDiscount={() =>
            updateSale((now) => ({ ...now, cart: { ...now.cart, discount: null, approval: null } }))
          }
          serviceCharge={serviceCharge}
          onWaive={changeWaived}
          onHold={hold}
          isBusy={billSwitch.isRunning}
          onPay={table?.mode === 'order' ? send : startPayment}
        />
        {problemDialog}
        {heldDialogs}
        {popup?.name === 'discount' && discountedLine !== undefined && vatRateBp !== undefined && (
          <DiscountDialog
            cart={cart}
            line={discountedLine}
            vatRateBp={vatRateBp}
            seller={seller}
            scanRejected={popup.scanRejected}
            onApply={applyDiscount}
            onClose={() => setPopup(null)}
          />
        )}
        {popup?.name === 'weight' && (
          <WeightDialog
            product={popup.product}
            scanRejected={popup.scanRejected}
            onClose={() => setPopup(null)}
            onAdd={(product, qtyMilli) => {
              setPopup(null);
              add(product, qtyMilli);
            }}
          />
        )}
        {popup?.name === 'options' && (
          <OptionsDialog
            product={popup.product}
            groups={popup.groups}
            scanRejected={popup.scanRejected}
            onClose={() => setPopup(null)}
            onAdd={(product, qtyMilli, modifiers) => {
              setPopup(null);
              add(product, qtyMilli, { modifiers });
            }}
          />
        )}
        {popup?.name === 'unknown-code' && (
          <Dialog title="ไม่พบสินค้านี้" onClose={() => setPopup(null)}>
            <p className={styles.code}>{popup.code}</p>
            <p>ยังไม่มีสินค้าที่ใช้บาร์โค้ดนี้ บิลไม่เปลี่ยน ลองค้นหาด้วยชื่อ หรือสแกนชิ้นถัดไปได้เลย</p>
            <Button variant="next" onClick={searchByName}>
              ค้นหาด้วยชื่อ
            </Button>
          </Dialog>
        )}
      </div>
    </div>
  );
}
