import { type Catalog, findVatRate, MoneyError } from '@pos/core';
import { type DeviceDatabase, readCatalog, readPullProgress, readShop } from '../sync/index.ts';

/** สินค้าที่เครื่องขายเก็บไว้ ไม่มีต้นทุนและแก้ไม่ได้ คืน `null` ถ้ายังรับข้อมูลร้านไม่ครบ */
export async function readLocalCatalog(database: DeviceDatabase): Promise<Catalog | null> {
  const { complete } = await readPullProgress(database);
  if (!complete) return null;
  const [rows, { shop, taxProfiles, context }] = await Promise.all([
    readCatalog(database),
    readShop(database),
  ]);
  const barcodes = new Map<string, string[]>();
  for (const { productId, barcode } of rows.productBarcodes) {
    barcodes.set(productId, [...(barcodes.get(productId) ?? []), barcode]);
  }
  return {
    vatRegistered: isVatRegistered({
      soldAt: new Date(),
      timeZone: shop?.timezone ?? '',
      taxProfiles,
      vatRates: context?.vatRates ?? [],
    }),
    categories: rows.categories.toSorted(
      (a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1),
    ),
    products: rows.products.map((product) => ({
      ...product,
      costSatang: null,
      barcodes: barcodes.get(product.id) ?? [],
    })),
  };
}

/** หน้านี้ดูได้อย่างเดียว ข้อมูลภาษีที่ใช้ไม่ได้จึงแค่ทำให้เห็นช่อง VAT หน้าขายเป็นคนเตือน */
function isVatRegistered(input: Parameters<typeof findVatRate>[0]): boolean {
  try {
    return findVatRate(input) !== null;
  } catch (error) {
    if (error instanceof MoneyError) return true;
    throw error;
  }
}
