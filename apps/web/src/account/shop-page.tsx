import { TaxProfileCard } from './tax-profile-card.tsx';

/** ข้อมูลของร้าน แต่ละเรื่องเป็นการ์ดที่โหลดและบันทึกเอง */
export function ShopPage({ onEnded }: { onEnded: () => void }) {
  return (
    <>
      <h1>ร้าน</h1>
      <TaxProfileCard onEnded={onEnded} />
    </>
  );
}
