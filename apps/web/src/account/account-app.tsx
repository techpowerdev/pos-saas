import type { DeviceProfile } from '@pos/core';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CatalogStart } from '../catalog/index.ts';
import { Button, Notice, useLeaveGuard } from '../platform/index.ts';
import { SaleScreen, type Seller as SaleSeller } from '../selling/index.ts';
import { BillsScreen, ShiftScreen } from '../shift-report/index.ts';
import { removeLeftPractice, SyncPill, startSync, useIsOrderOnly } from '../sync/index.ts';
import styles from './account.module.css';
import { ApiError, api, canWorkLocally, messageOf, setShownShop } from './api.ts';
import { CatalogTab, type OwnerSignIn, StockTab } from './catalog-tab.tsx';
import { CreateShopSteps, type OwnShop } from './create-shop.tsx';
import { DatabaseOpening } from './database-opening.tsx';
import { deviceStore } from './device-store.ts';
import { DevicesPage } from './devices-page.tsx';
import { ChooseDevice, PairDevice, RevokedDevice } from './enroll.tsx';
import { OfflineMembershipPage, RenewReminder } from './known-membership.tsx';
import { LockScreen, type Seller } from './lock-screen.tsx';
import { MembershipPage } from './membership-page.tsx';
import { OperatorPage } from './operator-page.tsx';
import { useOwnerApproval } from './owner-approval.tsx';
import { PhoneSignIn } from './phone-sign-in.tsx';
import { NO_ATTEMPTS } from './pin-attempts.ts';
import { PracticePage } from './practice-page.tsx';
import { PrivacyLink } from './privacy-link.tsx';
import { PromptpayPage } from './promptpay-page.tsx';
import { QuarantineReminder, QuarantineTab, useQuarantineTotals } from './quarantine-tab.tsx';
import { RecoveryNotices, useRecoveryStatus } from './recovery-notices.tsx';
import { RecoveryPage } from './recovery-page.tsx';
import { ReportTab } from './report-tab.tsx';
import { Screen } from './screen.tsx';
import { SetupPage } from './setup-page.tsx';
import { ShopPage } from './shop-page.tsx';
import { StaffPage } from './staff-page.tsx';
import { ROLE_NAMES } from './texts.ts';
import { useDeviceDatabase } from './use-device-database.ts';
import { useShopSetup } from './use-shop-setup.ts';

type View =
  | { name: 'loading' | 'sign-in' | 'create-shop' | 'revoked' | 'shop-changed' }
  | { name: 'recovery'; on: 'phone' | 'revoked' }
  | { name: 'pair'; dataLost: boolean }
  | { name: 'choose-device'; shop: OwnShop; usesFirstPin: boolean }
  | { name: 'failed'; message: string }
  | {
      name: 'owner';
      shop: OwnShop;
      isOperator: boolean;
      firstTab?: 'devices';
      recoveredAt?: string | undefined;
    }
  | { name: 'operator'; shop: OwnShop | null }
  | { name: 'device'; profile: DeviceProfile };

/** ตัดสินว่าเปิดแอปแล้วต้องเจอหน้าไหน จากตัวตนที่เซิร์ฟเวอร์เห็น หรือจากที่เครื่องจำไว้ตอนไม่มีเน็ต */
async function findView(justSignedIn: boolean): Promise<View> {
  try {
    const { device, owner } = await api.me();
    // ฐานข้อมูลของเครื่องนี้หายไปแล้ว ขายต่อด้วยรหัสเครื่องเดิมไม่ได้เพราะลำดับงานจะซ้ำ
    const dataLost =
      device?.status === 'active' && device.deviceId !== (await deviceStore.deviceId());
    if (device?.status === 'active' && !dataLost) {
      const profile = await api.device(device.shopId);
      await deviceStore.saveProfile(profile);
      return { name: 'device', profile };
    }
    if (device?.status === 'revoked') await deviceStore.markRevoked();
    else await deviceStore.forget();
    // เครื่องที่ข้อมูลหายไม่มีหน้าล็อกกัน สิทธิ์เจ้าของที่ค้างอยู่จึงใช้ไม่ได้ ต้องเพิ่งยืนยันเบอร์
    if (dataLost && !(owner && justSignedIn)) {
      if (owner) await api.endOwner();
      return { name: 'pair', dataLost };
    }
    if (owner?.operator) return { name: 'operator', shop: owner.shop };
    if (owner?.shop) return { name: 'owner', shop: owner.shop, isOperator: false };
    if (owner) {
      // เข้าใช้ด้วยเบอร์ใหม่ระหว่างรอร้านคืน ต้องไม่ถูกพาไปสมัครร้านใหม่
      const { mine } = await api.recovery();
      return mine ? { name: 'recovery', on: 'phone' } : { name: 'create-shop' };
    }
    return { name: device ? 'revoked' : 'sign-in' };
  } catch (error) {
    return (
      (canWorkLocally(error) && (await storedView())) || {
        name: 'failed',
        message: messageOf(error),
      }
    );
  }
}

/** หน้าที่เครื่องจำไว้ ใช้ได้โดยไม่ต้องรอเซิร์ฟเวอร์ */
async function storedView(): Promise<View | null> {
  const { profile, revoked } = await deviceStore.access();
  if (revoked) return { name: 'revoked' };
  return profile && { name: 'device', profile };
}

function shopIdOf(view: View): string | null {
  if (view.name === 'device') return view.profile.shop.id;
  if (view.name === 'choose-device') return view.shop.id;
  return view.name === 'owner' || view.name === 'operator' ? (view.shop?.id ?? null) : null;
}

const REFRESH_MS = 60_000;

export function AccountApp() {
  const [view, setView] = useState<View>({ name: 'loading' });
  const shownShopId = shopIdOf(view);
  // ต้องรู้ก่อนที่หน้าข้างในจะเริ่มเรียกเซิร์ฟเวอร์ใน useEffect
  useLayoutEffect(() => {
    setShownShop(shownShopId, () => setView({ name: 'shop-changed' }));
  }, [shownShopId]);
  const goPair = () => setView({ name: 'pair', dataLost: false });
  /** `restored` คือเพิ่งเอาเบอร์กลับหรือกู้ร้าน จึงเปิดหน้าเครื่องขายให้ตรวจก่อน */
  const load = useCallback(
    async (justSignedIn: boolean, restored = false, recoveredAt?: string) => {
      // เปิดหน้าล็อกจากข้อมูลในเครื่องทันที แล้วค่อยปรับตามเซิร์ฟเวอร์
      const stored = await storedView().catch(() => null);
      if (stored?.name === 'device') setView(stored);
      const found = await findView(justSignedIn);
      setView(
        restored && found.name === 'owner' ? { ...found, firstTab: 'devices', recoveredAt } : found,
      );
    },
    [],
  );
  const start = useCallback(() => load(false), [load]);
  useEffect(() => {
    start();
    // ค้างไว้ก็ไม่กระทบการขาย ลองลบใหม่ตอนเริ่มลองครั้งถัดไป
    removeLeftPractice().catch(() => {});
  }, [start]);

  const signOut = async () => {
    await api.endOwner();
    start();
  };

  // เริ่มใหม่เมื่อเปลี่ยนหน้า เพราะการจับคู่ใหม่เปลี่ยนฐานข้อมูล
  const syncKey = view.name === 'device' ? view.profile.device.id : view.name;
  useEffect(() => {
    if (syncKey === 'loading') return;
    let stop = () => {};
    let isCurrent = true;
    const onRevoked = () => setView((now) => (now.name === 'device' ? { name: 'revoked' } : now));
    deviceStore
      .database()
      .then((database) => {
        if (database && isCurrent) stop = startSync(database, { onRevoked });
      })
      // หน้าที่ต้องใช้ฐานข้อมูลบอกปัญหานี้เอง
      .catch(() => {});
    return () => {
      isCurrent = false;
      stop();
    };
  }, [syncKey]);

  switch (view.name) {
    case 'loading':
      return (
        <main className={styles.screen}>
          <p role="status">กำลังเปิดแอป</p>
        </main>
      );
    case 'failed':
      return (
        <Screen title="เปิดแอปไม่สำเร็จ" lead={view.message}>
          <Button variant="next" onClick={start}>
            ลองใหม่
          </Button>
        </Screen>
      );
    case 'shop-changed':
      return (
        <Screen
          title="เบราว์เซอร์นี้เข้าใช้อีกร้านแล้ว"
          lead="อีกแท็บเปลี่ยนไปเข้าร้านอื่น ค่าที่กรอกค้างไว้ในแท็บนี้ยังไม่ถูกบันทึก ถ้าจะแก้ร้านเดิม ให้ออกจากระบบแล้วเข้าด้วยเบอร์ของร้านนั้น"
        >
          <Button variant="next" onClick={start}>
            เปิดร้านที่เข้าใช้อยู่
          </Button>
        </Screen>
      );
    case 'sign-in':
      return (
        <SignInScreen
          onDone={(restored) => load(true, restored)}
          onRecover={() => setView({ name: 'recovery', on: 'phone' })}
          onPair={goPair}
        />
      );
    case 'pair':
      return (
        <PairDevice
          dataLost={view.dataLost}
          onDone={start}
          onOwner={() => setView({ name: 'sign-in' })}
        />
      );
    case 'create-shop':
      return (
        <CreateShopSteps
          onDone={(shop, usesFirstPin) => setView({ name: 'choose-device', shop, usesFirstPin })}
          onRecover={() => setView({ name: 'recovery', on: 'phone' })}
        />
      );
    case 'choose-device':
      return (
        <ChooseDevice
          shopName={view.shop.name}
          usesFirstPin={view.usesFirstPin}
          onEnrolled={start}
          onOther={start}
        />
      );
    case 'revoked':
      return (
        <RevokedDevice
          onPair={goPair}
          onRecover={() => setView({ name: 'recovery', on: 'revoked' })}
        />
      );
    case 'recovery':
      return view.on === 'phone' ? (
        <RecoveryPage
          key="phone"
          on="phone"
          backLabel="ออกจากระบบ"
          onBack={signOut}
          onCreateShop={() => setView({ name: 'create-shop' })}
          onCompleted={(openedAt) => load(true, true, openedAt)}
        />
      ) : (
        <RecoveryPage
          key="revoked"
          on="revoked"
          backLabel="ย้อนกลับ"
          onBack={start}
          onSignIn={() => setView({ name: 'sign-in' })}
          onCompleted={start}
        />
      );
    case 'owner':
      return (
        <OwnerPages
          // ยืนยันตัวใหม่แล้วเป็นอีกร้าน ค่าที่กรอกค้างไว้ต้องไม่ตามไป
          key={view.shop.id}
          title={view.shop.name}
          detail="เครื่องของเจ้าของ"
          currentDeviceId={null}
          discountCapBp={0}
          sellerId={null}
          onEnded={start}
          onStaffChanged={async () => {}}
          onRenamed={async (name) =>
            setView((now) => (now.name === 'owner' ? { ...now, shop: { ...now.shop, name } } : now))
          }
          online
          signIn={{ method: 'otp', shopId: view.shop.id }}
          firstTab={view.firstTab}
          recoveredAt={view.recoveredAt}
          exitLabel={view.isOperator ? 'กลับหน้าทีมงาน' : 'ออกจากระบบ'}
          onExit={view.isOperator ? start : signOut}
        />
      );
    case 'operator': {
      const { shop } = view;
      return (
        <Page
          title="ค่าสมาชิกของร้าน"
          detail="หน้าของทีมงาน"
          exit={<Button onClick={signOut}>ออกจากระบบ</Button>}
        >
          <OperatorPage onEnded={start} />
          <Button
            variant="plain"
            onClick={() =>
              setView(shop ? { name: 'owner', shop, isOperator: true } : { name: 'create-shop' })
            }
          >
            {shop ? `เปิดร้าน ${shop.name}` : 'สมัครร้านของตัวเอง'}
          </Button>
        </Page>
      );
    }
    case 'device':
      return (
        <DeviceApp
          profile={view.profile}
          onProfile={(profile) => setView({ name: 'device', profile })}
          onRevoked={() => setView({ name: 'revoked' })}
        />
      );
  }
}

type SignInScreenProps = {
  onDone: (restored: boolean) => void;
  /** ยืนยันเบอร์ใหม่แล้ว จะขอร้านคืน */
  onRecover: () => void;
  onPair: () => void;
};

function SignInScreen({ onDone, onRecover, onPair }: SignInScreenProps) {
  /** เบอร์ที่ใส่เพิ่งถูกเปลี่ยนออกจากร้าน ไม่ใช่ขั้นของการสมัครแล้ว */
  const [isRestoring, setIsRestoring] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);
  const signIn = <PhoneSignIn onDone={onDone} onRestoring={setIsRestoring} />;
  if (isRecovering) {
    return (
      <Screen
        title="เบอร์เจ้าของใช้ไม่ได้แล้ว"
        lead="เข้าใช้ด้วยเบอร์ใหม่ก่อน แล้วขอร้านคืนหรือดูคำขอที่เปิดไว้"
        onBack={() => setIsRecovering(false)}
      >
        <PhoneSignIn
          label="เบอร์ใหม่ของเจ้าของ"
          onDone={(restored) => (restored ? onDone(true) : onRecover())}
        />
      </Screen>
    );
  }
  return (
    <Screen
      {...(isRestoring
        ? { title: 'เอาเบอร์กลับมาใช้' }
        : {
            step: 1,
            title: 'ใส่เบอร์โทรของเจ้าของร้าน',
            lead: 'เราจะส่งรหัส 6 ตัวทาง SMS ใช้ได้ทั้งสมัครใหม่และเข้าร้านเดิม ไม่ต้องตั้งรหัสผ่าน',
          })}
    >
      {signIn}
      {!isRestoring && (
        <>
          <PrivacyLink />
          <Button onClick={onPair}>จับคู่เครื่องนี้กับร้าน</Button>
          <Button variant="plain" onClick={() => setIsRecovering(true)}>
            เบอร์เจ้าของใช้ไม่ได้แล้ว
          </Button>
        </>
      )}
    </Screen>
  );
}

type DeviceAppProps = {
  profile: DeviceProfile;
  onProfile: (profile: DeviceProfile) => void;
  onRevoked: () => void;
};

/** เครื่องขายที่จับคู่แล้ว ล็อกไว้จนกว่าจะใส่ PIN */
function DeviceApp({ profile, onProfile, onRevoked }: DeviceAppProps) {
  const [seller, setSeller] = useState<Seller | null>(null);
  /** ล็อกเพื่อให้เจ้าของใส่ PIN แล้วไปหน้าค่าสมาชิกเลย */
  const [isRenewing, setIsRenewing] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);
  const [recoveredAt, setRecoveredAt] = useState<string>();

  const refresh = async () => {
    try {
      const latest = await api.device();
      await deviceStore.saveProfile(latest);
      onProfile(latest);
      // คนที่ถูกเลิกใช้ออกจากเครื่องทันทีที่เครื่องรู้
      setSeller((now) => (latest.staff.some((person) => person.id === now?.id) ? now : null));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'device_revoked') onRevoked();
    }
  };
  // แท็บเล็ตที่เปิดค้างไว้ต้องรู้ว่าถูกถอด หรือมีคนเลิกใช้หรือเปลี่ยน PIN แล้ว
  const latestRefresh = useRef(refresh);
  useEffect(() => {
    latestRefresh.current = refresh;
  });
  useEffect(() => {
    const run = () => {
      if (document.visibilityState === 'visible') latestRefresh.current();
    };
    const timer = setInterval(run, REFRESH_MS);
    window.addEventListener('online', run);
    document.addEventListener('visibilitychange', run);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', run);
      document.removeEventListener('visibilitychange', run);
    };
  }, []);

  const lock = () => {
    setIsRenewing(false);
    setRecoveredAt(undefined);
    setSeller(null);
    refresh();
  };
  const lockToRenew = () => {
    lock();
    setIsRenewing(true);
  };
  if (isRecovering) {
    const owner = profile.staff.find(({ role }) => role === 'owner');
    return (
      <RecoveryPage
        on="device"
        backLabel="กลับไปหน้าใส่ PIN"
        onBack={() => setIsRecovering(false)}
        onCompleted={async (openedAt) => {
          // PIN ใหม่ต้องใช้บนเครื่องนี้ได้ทันที
          await refresh();
          if (owner) {
            await deviceStore.changeAttempts(owner.id, () => NO_ATTEMPTS).catch(() => {});
            setRecoveredAt(openedAt);
            setSeller({ id: owner.id, name: owner.name, role: 'owner', online: true });
          }
          setIsRecovering(false);
        }}
      />
    );
  }
  if (!seller) {
    return (
      <LockScreen
        profile={profile}
        onRecover={() => setIsRecovering(true)}
        onOpen={(opened) => {
          setSeller(opened);
          // PIN คนขายตรวจในเครื่อง จึงถามเซิร์ฟเวอร์ตามหลังโดยไม่ให้คนขายรอ
          refresh();
        }}
        onRevoked={onRevoked}
        onProfileChange={refresh}
      />
    );
  }

  const detail = `${profile.register.name}: ${seller.name} (${ROLE_NAMES[seller.role]})`;
  const person = profile.staff.find(({ id }) => id === seller.id);
  if (seller.role === 'owner' && person) {
    return (
      <OwnerPages
        title={profile.shop.name}
        detail={detail}
        currentDeviceId={profile.device.id}
        discountCapBp={profile.shop.discountCapBp}
        sellerId={seller.id}
        onEnded={lock}
        onStaffChanged={refresh}
        onRenamed={refresh}
        online={seller.online}
        signIn={{
          method: 'pin',
          person,
          onSignedIn: () => setSeller((now) => now && { ...now, online: true }),
        }}
        exitLabel="เปลี่ยนคนขาย"
        onExit={lock}
        firstTab={recoveredAt ? 'devices' : isRenewing ? 'membership' : undefined}
        recoveredAt={recoveredAt}
        onSignInToRenew={lockToRenew}
      />
    );
  }
  return (
    <CashierPages
      title={profile.shop.name}
      detail={detail}
      sellerId={seller.id}
      discountCapBp={profile.shop.discountCapBp}
      onExit={lock}
      onRenew={lockToRenew}
      onRevoked={onRevoked}
    />
  );
}

type CashierPagesProps = {
  title: string;
  detail: string;
  sellerId: string;
  discountCapBp: number;
  onExit: () => void;
  onRenew: () => void;
  onRevoked: () => void;
};

type CashierTab = 'sale' | 'bills' | 'catalog' | 'shift';
const CASHIER_TABS: readonly [CashierTab, string][] = [
  ['sale', 'ขาย'],
  ['bills', 'บิล'],
  ['catalog', 'สินค้า'],
  ['shift', 'กะ'],
];

/** เครื่องที่รับออเดอร์อย่างเดียวไม่มีลิ้นชัก จึงไม่มีหน้าบิลซึ่งคืนเงินได้ และหน้ากะ */
function useStationTabs<Id extends string>(
  tabs: readonly [Id, string][],
  current: Id,
): readonly [Id, string][] {
  const isOrderOnly = useIsOrderOnly(useDeviceDatabase().database);
  if (!isOrderOnly) return tabs;
  return tabs
    .filter(([id]) => id === current || (id !== 'bills' && id !== 'shift')) // เพิ่งปิดกะยังดูสรุปได้
    .map(([id, name]) => [id, id === 'sale' ? 'โต๊ะ' : name]);
}

function CashierPages(props: CashierPagesProps) {
  const { title, detail, sellerId, discountCapBp, onExit, onRenew, onRevoked } = props;
  const [tab, setTab] = useState<CashierTab>('sale');
  const tabs = useStationTabs(CASHIER_TABS, tab);
  return (
    <Page
      title={title}
      detail={detail}
      status={<DeviceSyncPill />}
      exit={<Button onClick={onExit}>เปลี่ยนคนขาย</Button>}
      fullScreen={tab === 'sale'}
      nav={<Tabs label="เมนูคนขาย" tabs={tabs} current={tab} onSelect={setTab} />}
    >
      {tab === 'sale' && (
        <DeviceSale seller={{ id: sellerId, role: 'cashier', discountCapBp }} onRenew={onRenew} />
      )}
      {tab === 'bills' && <DeviceBills sellerId={sellerId} onSell={() => setTab('sale')} />}
      {tab === 'catalog' && <StockTab sellerId={sellerId} onRevoked={onRevoked} />}
      {tab === 'shift' && <DeviceShift sellerId={sellerId} onSell={() => setTab('sale')} />}
    </Page>
  );
}

function DeviceSyncPill() {
  const { database } = useDeviceDatabase();
  return database && <SyncPill database={database} />;
}

/** หน้าขายบนฐานข้อมูลที่แอปเปิดไว้แล้ว */
function DeviceShift({ sellerId, onSell }: { sellerId: string; onSell: () => void }) {
  const { database, failed, retry } = useDeviceDatabase();
  if (!database) return <DatabaseOpening failed={failed} onRetry={retry} what="หน้ากะ" />;
  return <ShiftScreen database={database} sellerId={sellerId} onSell={onSell} />;
}

/** ใช้ฐานข้อมูลที่แอปเปิดไว้แล้ว และต้องไม่แสดงระหว่างบิลทดสอบ (E2) */
function DeviceBills({ sellerId, onSell }: { sellerId: string; onSell: () => void }) {
  const { database, failed, retry } = useDeviceDatabase();
  const { askOwner, approvalDialog } = useOwnerApproval();
  if (!database) return <DatabaseOpening failed={failed} onRetry={retry} what="หน้าบิล" />;
  return (
    <>
      <BillsScreen database={database} sellerId={sellerId} askOwner={askOwner} onSell={onSell} />
      {approvalDialog}
    </>
  );
}

function DeviceSale({ seller, onRenew }: { seller: SaleSeller; onRenew: () => void }) {
  const { database, failed, retry } = useDeviceDatabase();
  const { askOwner, approvalDialog } = useOwnerApproval();
  if (!database) return <DatabaseOpening failed={failed} onRetry={retry} what="หน้าขาย" />;
  return (
    <>
      <SaleScreen database={database} seller={seller} askOwner={askOwner} onRenew={onRenew} />
      {approvalDialog}
    </>
  );
}

type OwnerPagesProps = {
  title: string;
  detail: string;
  currentDeviceId: string | null;
  discountCapBp: number;
  /** `null` คือไม่ได้อยู่บนเครื่องขาย */
  sellerId: string | null;
  onEnded: () => void;
  onStaffChanged: () => Promise<void>;
  onRenamed: (name: string) => Promise<void>;
  /** ได้สิทธิ์เจ้าของจากเซิร์ฟเวอร์แล้ว ถ้ายังจะใช้ได้เฉพาะงานที่ทำในเครื่องได้ */
  online: boolean;
  signIn: OwnerSignIn;
  exitLabel: string;
  onExit: () => void;
  firstTab?: Tab | undefined;
  /** เวลาเปิดคำขอของร้านที่เพิ่งกู้คืน */
  recoveredAt?: string | undefined;
  /** กลับไปใส่ PIN ใหม่ตอนต่อเน็ตแล้ว มีเฉพาะเครื่องขาย */
  onSignInToRenew?: () => void;
};

type Tab =
  | 'start'
  | 'sale'
  | 'bills'
  | 'catalog'
  | 'shift'
  | 'report'
  | 'devices'
  | 'staff'
  | 'promptpay'
  | 'shop'
  | 'quarantine'
  | 'membership';

function OwnerPages(props: OwnerPagesProps) {
  const { title, detail, currentDeviceId, onEnded, onStaffChanged, online } = props;
  const [chosen, setTab] = useState<Tab>(props.firstTab ?? (online ? 'start' : 'sale'));
  const { isNew, setup, error, load } = useShopSetup(online, chosen, onEnded);
  const tab = chosen === 'start' && isNew === false ? 'devices' : chosen;
  /** วิธีเพิ่มสินค้าที่เลือกจากหน้าเริ่มต้น */
  const [catalogStart, setCatalogStart] = useState<CatalogStart | undefined>();
  const { leave, onLeaveStateChange, leaveDialog } = useLeaveGuard();
  const { totals, report } = useQuarantineTotals(online);
  const count = totals ? totals.billCount + totals.otherCount : 0;
  const { status: recovery, setStatus: setRecovery } = useRecoveryStatus();
  const tabs: [Tab, string][] = [
    ...(isNew ? [['start', 'เริ่มต้น'] satisfies [Tab, string]] : []),
    // เครื่องของเจ้าของที่ไม่ได้จับคู่ไม่มีฐานข้อมูลให้ขาย
    ...(currentDeviceId
      ? ([
          ['sale', 'ขาย'],
          ['bills', 'บิล'],
        ] satisfies [Tab, string][])
      : []),
    ['catalog', 'สินค้า'],
    ...(currentDeviceId ? [['shift', 'กะ'] satisfies [Tab, string]] : []),
    ...(online
      ? ([
          ['report', 'รายงาน'],
          ['devices', 'เครื่องขาย'],
          ['staff', 'พนักงาน'],
          ['promptpay', 'พร้อมเพย์'],
          ['shop', 'ร้าน'],
          ['quarantine', count > 0 ? `บิลที่ต้องตรวจ (${count})` : 'บิลที่ต้องตรวจ'],
        ] satisfies [Tab, string][])
      : []),
    ['membership', 'ค่าสมาชิก'],
  ];
  const renew = () => leave(() => setTab('membership'));
  const [isPractising, setIsPractising] = useState(false);
  const shownTabs = useStationTabs(tabs, tab);
  if (isPractising && props.sellerId) {
    return (
      <PracticePage
        title={title}
        sellerId={props.sellerId}
        discountCapBp={props.discountCapBp}
        onEnd={() => setIsPractising(false)}
      />
    );
  }
  const practise = props.sellerId ? () => setIsPractising(true) : null;
  return (
    <Page
      title={title}
      detail={detail}
      status={currentDeviceId && <DeviceSyncPill />}
      exit={<Button onClick={() => leave(props.onExit)}>{props.exitLabel}</Button>}
      fullScreen={tab === 'sale'}
      nav={
        <>
          {!online && tab === 'sale' && (
            <Notice icon="cloud">ตอนนี้ไม่มีเน็ต จัดการเครื่องและพนักงานได้เมื่อต่อเน็ตแล้วใส่ PIN อีกครั้ง</Notice>
          )}
          {recovery && <RecoveryNotices notices={recovery.notices} onChange={setRecovery} />}
          <Tabs
            label="เมนูเจ้าของ"
            tabs={shownTabs}
            current={tab}
            onSelect={(id) =>
              leave(() => {
                setCatalogStart(undefined);
                setTab(id);
              })
            }
          />
          {online && tab !== 'sale' && tab !== 'quarantine' && totals && (
            <QuarantineReminder
              totals={totals}
              onOpen={() =>
                leave(() => {
                  setCatalogStart(undefined);
                  setTab('quarantine');
                })
              }
            />
          )}
          {online && tab !== 'sale' && tab !== 'membership' && <RenewReminder onRenew={renew} />}
        </>
      }
    >
      {tab === 'start' && isNew === null && <p role="status">กำลังเปิดหน้าร้าน</p>}
      {tab === 'start' && isNew && (
        <SetupPage
          setup={setup}
          error={error}
          onRetry={load}
          onPractise={practise}
          onAddProducts={(start) => {
            setCatalogStart(start);
            setTab('catalog');
          }}
          onOpen={setTab}
        />
      )}
      {tab === 'sale' && props.sellerId && (
        <DeviceSale
          seller={{ id: props.sellerId, role: 'owner', discountCapBp: props.discountCapBp }}
          onRenew={renew}
        />
      )}
      {tab === 'bills' && props.sellerId && (
        <DeviceBills sellerId={props.sellerId} onSell={() => setTab('sale')} />
      )}
      {tab === 'shift' && props.sellerId && (
        <DeviceShift sellerId={props.sellerId} onSell={() => setTab('sale')} />
      )}
      {tab === 'catalog' && (
        <CatalogTab
          signIn={props.signIn}
          onEnded={onEnded}
          onLeaveStateChange={onLeaveStateChange}
          leave={leave}
          start={catalogStart}
          onStartClosed={() => {
            setCatalogStart(undefined);
            setTab('start');
          }}
        />
      )}
      {tab === 'report' && <ReportTab onEnded={onEnded} />}
      {tab === 'devices' && (
        <DevicesPage
          currentDeviceId={currentDeviceId}
          onEnded={onEnded}
          onEnrolled={onEnded}
          recoveredAt={props.recoveredAt}
        />
      )}
      {tab === 'staff' && <StaffPage onEnded={onEnded} onChanged={onStaffChanged} />}
      {tab === 'promptpay' && <PromptpayPage onEnded={onEnded} />}
      {tab === 'shop' && (
        <ShopPage
          onEnded={onEnded}
          onChanged={onStaffChanged}
          onRenamed={props.onRenamed}
          onPractise={practise}
        />
      )}
      {tab === 'membership' && online && <MembershipPage onEnded={onEnded} />}
      {tab === 'membership' && !online && props.onSignInToRenew && (
        <OfflineMembershipPage onSignIn={props.onSignInToRenew} />
      )}
      {tab === 'quarantine' && <QuarantineTab onEnded={onEnded} onTotals={report} />}
      {leaveDialog}
    </Page>
  );
}

type TabsProps<Id extends string> = {
  label: string;
  tabs: readonly (readonly [Id, string])[];
  current: Id;
  onSelect: (id: Id) => void;
};

function Tabs<Id extends string>({ label, tabs, current, onSelect }: TabsProps<Id>) {
  return (
    <nav className={styles.tabs} aria-label={label}>
      {tabs.map(([id, name]) => (
        <button
          key={id}
          type="button"
          aria-current={id === current ? 'page' : undefined}
          onClick={() => {
            if (id !== current) onSelect(id);
          }}
        >
          {name}
        </button>
      ))}
    </nav>
  );
}

type PageProps = {
  title: string;
  detail: string;
  /** ป้ายรอส่ง มีเฉพาะเครื่องขาย */
  status?: ReactNode;
  exit: ReactNode;
  nav?: ReactNode;
  /** เนื้อหาสูงเท่าที่จอเหลือและเลื่อนเอง ใช้กับหน้าขาย */
  fullScreen?: boolean;
  children: ReactNode;
};

/** โครงหน้าหลังเข้าใช้ ใช้จนกว่าจะมีเมนูหลัก */
function Page({ title, detail, status, exit, nav, fullScreen, children }: PageProps) {
  return (
    <div className={styles.page} data-full-screen={fullScreen ? '' : undefined}>
      <header className={styles.pageHead}>
        <div>
          <strong>{title}</strong>
          <span>{detail}</span>
        </div>
        {status}
        {exit}
      </header>
      {nav}
      <main className={styles.pageBody}>{children}</main>
    </div>
  );
}
