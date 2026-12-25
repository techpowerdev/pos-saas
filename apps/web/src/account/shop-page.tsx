import { ShopTypeCard } from './shop-type-card.tsx';

type ShopPageProps = {
  onEnded: () => void;
  /** ให้เครื่องนี้ใช้ค่าใหม่ทันที */
  onChanged: () => Promise<void>;
};

/** ค่าของร้าน แต่ละเรื่องเป็นการ์ดของตัวเอง */
export function ShopPage({ onEnded, onChanged }: ShopPageProps) {
  return (
    <>
      <h1>ร้าน</h1>
      <ShopTypeCard onEnded={onEnded} onChanged={onChanged} />
    </>
  );
}
