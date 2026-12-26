import { useState } from 'react';
import { Button, Card, ignoreRepeatTap } from '../platform/index.ts';
import { TablesCard, TablesPage } from '../restaurant/index.ts';
import styles from './account.module.css';
import { IdCardNameCard } from './id-card-name-card.tsx';
import { LegalCard } from './legal-card.tsx';
import { useOwnerConnection } from './owner-connection.ts';
import { OwnerPhoneCard } from './owner-phone-card.tsx';
import { ShopNameCard } from './shop-name-card.tsx';
import { ShopTypeCard } from './shop-type-card.tsx';
import { TaxProfileCard } from './tax-profile-card.tsx';

type ShopPageProps = {
  onEnded: () => void;
  /** ให้เครื่องนี้ใช้ค่าใหม่ทันที */
  onChanged: () => Promise<void>;
  onRenamed: (name: string) => Promise<void>;
  /** `null` คือไม่ได้อยู่บนเครื่องขาย */
  onPractise: (() => void) | null;
};

/** ข้อมูลของร้าน แต่ละเรื่องเป็นการ์ดที่โหลดและบันทึกเอง */
export function ShopPage({ onEnded, onChanged, onRenamed, onPractise }: ShopPageProps) {
  const connection = useOwnerConnection(onEnded);
  const [isManagingTables, setIsManagingTables] = useState(false);
  if (isManagingTables) {
    return <TablesPage connection={connection} onBack={() => setIsManagingTables(false)} />;
  }
  return (
    <>
      <h1>ร้าน</h1>
      <ShopNameCard onEnded={onEnded} onRenamed={onRenamed} />
      <TaxProfileCard onEnded={onEnded} />
      <ShopTypeCard onEnded={onEnded} onChanged={onChanged} />
      <TablesCard connection={connection} onOpen={() => setIsManagingTables(true)} />
      <OwnerPhoneCard onEnded={onEnded} />
      <IdCardNameCard onEnded={onEnded} />
      {onPractise && (
        <Card>
          <div className={styles.item}>
            <div>
              <h2>ลองขาย</h2>
              <p className={styles.detail}>ฝึกขายโดยไม่นับยอด</p>
            </div>
            <Button
              aria-label="เปิดการลองขาย"
              onClick={({ nativeEvent }) => {
                ignoreRepeatTap(nativeEvent);
                onPractise();
              }}
            >
              เปิด
            </Button>
          </div>
        </Card>
      )}
      <LegalCard onEnded={onEnded} />
    </>
  );
}
