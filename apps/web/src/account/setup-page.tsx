import type { ShopSetup } from '@pos/core';
import { STARTER_MENU } from '@pos/core';
import { type ReactNode, useState } from 'react';
import type { CatalogStart } from '../catalog/index.ts';
import { Button, Card, Icon, Notice } from '../platform/index.ts';
import styles from './account.module.css';
import { Choice } from './choice.tsx';

type SetupPageProps = {
  setup: ShopSetup | null;
  error: string | null;
  onRetry: () => void;
  /** เครื่องนี้เป็นเครื่องขาย */
  canSell: boolean;
  onAddProducts: (start: CatalogStart) => void;
  onOpen: (tab: 'sale' | 'devices' | 'shop' | 'promptpay' | 'staff') => void;
};

/** หน้าแรกของร้านที่ยังไม่มีบิล บอกว่าต้องทำอะไรต่อจึงจะขายได้ */
export function SetupPage({ setup, error, onRetry, ...actions }: SetupPageProps) {
  if (!setup) {
    return (
      <>
        <h1>เริ่มต้น</h1>
        {error === null ? (
          <p role="status">กำลังดูว่าตั้งค่าอะไรไปแล้ว</p>
        ) : (
          <>
            <Notice tone="error">{error}</Notice>
            <Button onClick={onRetry}>ลองใหม่</Button>
          </>
        )}
      </>
    );
  }
  return setup.productCount === 0 ? (
    <ChooseProducts isCafe={setup.businessType === 'cafe'} onNext={actions.onAddProducts} />
  ) : (
    <SetupList setup={setup} canSell={actions.canSell} onOpen={actions.onOpen} />
  );
}

type ChooseProductsProps = { isCafe: boolean; onNext: (start: CatalogStart) => void };

function ChooseProducts({ isCafe, onNext }: ChooseProductsProps) {
  const [start, setStart] = useState<CatalogStart>(isCafe ? 'starter' : 'import');
  const choices: { start: CatalogStart; title: string; detail: string }[] = [
    ...(isCafe
      ? [
          {
            start: 'starter' as const,
            title: 'ใช้เมนูร้านกาแฟตัวอย่าง',
            detail: `${STARTER_MENU.length} รายการ แก้ชื่อและราคาก่อนเพิ่มได้`,
          },
        ]
      : []),
    { start: 'import', title: 'นำเข้าจาก Excel', detail: 'มีไฟล์ตัวอย่างให้ดาวน์โหลด' },
    { start: 'product', title: 'เพิ่มเองทีละรายการ', detail: 'ใส่แค่ชื่อกับราคาก็พอ' },
  ];
  return (
    <>
      <h1>เพิ่มสินค้าก่อนเริ่มขาย</h1>
      <p className={styles.detail}>เริ่มจากไม่กี่อย่างก็ขายได้ เพิ่มทีหลังได้ตลอด</p>
      <fieldset className={styles.choices}>
        <legend className={styles.srOnly}>วิธีเพิ่มสินค้า</legend>
        {choices.map((choice) => (
          <Choice
            key={choice.start}
            title={choice.title}
            detail={choice.detail}
            selected={choice.start === start}
            onClick={() => setStart(choice.start)}
          />
        ))}
      </fieldset>
      <Button variant="next" onClick={() => onNext(start)}>
        ไปต่อ
      </Button>
    </>
  );
}

type SetupListProps = Pick<SetupPageProps, 'canSell' | 'onOpen'> & { setup: ShopSetup };

function SetupList({ setup, canSell, onOpen }: SetupListProps) {
  const { productCount, hasDevice, hasTaxId, hasPromptpay, staffCount } = setup;
  return (
    <>
      <h1>{hasDevice ? 'พร้อมขายแล้ว' : 'เหลือจับคู่เครื่องขาย'}</h1>
      <p className={styles.detail}>
        {hasDevice ? 'เรื่องที่ข้ามได้ ทำทีหลังได้จากแท็บด้านบน' : 'ใช้มือถือหรือแท็บเล็ตเครื่องไหนขายก็ได้'}
      </p>
      <Card>
        <ul className={styles.setup}>
          <Row title="สินค้า" detail={`${productCount.toLocaleString('en')} รายการ`} />
          <Row
            title="เครื่องขาย"
            detail={canSell ? 'เครื่องนี้' : hasDevice ? 'จับคู่แล้ว' : 'ยังไม่ได้จับคู่'}
            action={!hasDevice && <Button onClick={() => onOpen('devices')}>จับคู่</Button>}
          />
          <Row
            title="เลขผู้เสียภาษี"
            detail={hasTaxId ? 'ใส่แล้ว' : 'กฎหมายกำหนดให้มีบนใบเสร็จ'}
            action={
              !hasTaxId && (
                <Button aria-label="ใส่เลขผู้เสียภาษี" onClick={() => onOpen('shop')}>
                  ใส่เลข
                </Button>
              )
            }
          />
          <Row
            title="พร้อมเพย์"
            detail={hasPromptpay ? 'ตั้งแล้ว' : 'ข้ามได้ รับเงินสดก่อน'}
            action={
              !hasPromptpay && (
                <Button aria-label="ตั้งค่าพร้อมเพย์" onClick={() => onOpen('promptpay')}>
                  ตั้งค่า
                </Button>
              )
            }
          />
          <Row
            title="พนักงาน"
            detail={staffCount > 1 ? `${staffCount} คน` : 'ข้ามได้ ขายคนเดียวได้'}
            action={
              staffCount <= 1 && (
                <Button aria-label="เพิ่มพนักงาน" onClick={() => onOpen('staff')}>
                  เพิ่ม
                </Button>
              )
            }
          />
        </ul>
      </Card>
      {canSell && (
        <Button variant="next" onClick={() => onOpen('sale')}>
          เริ่มขาย
        </Button>
      )}
      {!canSell && hasDevice && <Notice icon="sale">เปิดแอปที่เครื่องขายแล้วใส่ PIN เพื่อเริ่มขาย</Notice>}
    </>
  );
}

type RowProps = { title: string; detail: string; action?: ReactNode };

/** แถวที่ไม่มีปุ่มคือเสร็จแล้ว */
function Row({ title, detail, action }: RowProps) {
  return (
    <li data-done={action ? undefined : ''}>
      <div className={styles.setupText}>
        <h2>{title}</h2>
        <p className={styles.detail}>{detail}</p>
      </div>
      {action || <Icon name="ok" size={28} />}
    </li>
  );
}
