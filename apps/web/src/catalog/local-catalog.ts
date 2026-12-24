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
  const barcodes = groupBy(rows.productBarcodes, ({ productId }) => productId);
  const inOrder = <Row extends { id: string; sortOrder: number }>(list: readonly Row[]) =>
    list.toSorted((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1));
  const modifiers = groupBy(inOrder(rows.modifiers), ({ groupId }) => groupId);
  const links = groupBy(
    rows.productModifierGroups.toSorted((a, b) => a.sortOrder - b.sortOrder),
    ({ productId }) => productId,
  );
  return {
    vatRegistered: isVatRegistered({
      soldAt: new Date(),
      timeZone: shop?.timezone ?? '',
      taxProfiles,
      vatRates: context?.vatRates ?? [],
    }),
    categories: inOrder(rows.categories),
    products: rows.products.map((product) => ({
      ...product,
      costSatang: null,
      // ยอดในเครื่องเปลี่ยนทุกบิล จึงอ่านแยกด้วย `useLocalStock`
      onHandMilli: 0,
      barcodes: barcodes.get(product.id)?.map(({ barcode }) => barcode) ?? [],
      modifierGroupIds: links.get(product.id)?.map(({ groupId }) => groupId) ?? [],
    })),
    modifierGroups: inOrder(rows.modifierGroups).map(({ minSelect, ...group }) => ({
      ...group,
      minSelect: minSelect > 0 ? 1 : 0,
      modifiers: modifiers.get(group.id) ?? [],
    })),
  };
}

function groupBy<Row>(rows: readonly Row[], keyOf: (row: Row) => string): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group) group.push(row);
    else groups.set(keyOf(row), [row]);
  }
  return groups;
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
