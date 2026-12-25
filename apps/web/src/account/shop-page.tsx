import { ShopTypeCard } from './shop-type-card.tsx';
import { TaxProfileCard } from './tax-profile-card.tsx';

type ShopPageProps = {
  onEnded: () => void;
  /** ให้เครื่องนี้ใช้ค่าใหม่ทันที */
  onChanged: () => Promise<void>;
};

/** ข้อมูลของร้าน แต่ละเรื่องเป็นการ์ดที่โหลดและบันทึกเอง */
export function ShopPage({ onEnded, onChanged }: ShopPageProps) {
  return (
    <>
      <h1>ร้าน</h1>
      <TaxProfileCard onEnded={onEnded} />
      <ShopTypeCard onEnded={onEnded} onChanged={onChanged} />
    </>
  );
}
