import type { DeviceDatabase } from './database.ts';
import { withLocalErrors } from './local-error.ts';

export type Stations = {
  /** ชื่อจุดของเครื่องนี้ */
  ownName: string;
  hasOthers: boolean;
  /** ชื่อจุดอื่นที่รับเงินได้ */
  payAt: string[];
  /** จุดนี้รับออเดอร์อย่างเดียว */
  isOwnOrderOnly: boolean;
};

/** เรียกใน transaction ที่อ่าน `state` และ `registers` ได้ */
export async function readStations(database: DeviceDatabase): Promise<Stations> {
  const { registerId } = await database.requireDevice();
  const stations = await database.registers.toArray();
  const own = stations.find(({ id }) => id === registerId);
  const others = stations.filter((station) => station !== own);
  // แถวที่รับมาก่อนอัปเดตแอปไม่มีช่องนี้ และรับเงินได้
  const isPaying = ({ takesPayment }: { takesPayment?: boolean }) => takesPayment !== false;
  return {
    ownName: own?.name ?? '',
    hasOthers: others.length > 0,
    payAt: others
      .filter(isPaying)
      .sort((a, b) => (a.code < b.code ? -1 : 1))
      .map(({ name }) => name),
    isOwnOrderOnly: own !== undefined && !isPaying(own),
  };
}

/** กะที่เปิดอยู่ต้องรับเงินและปิดได้จนจบ แม้เจ้าของเปลี่ยนจุดนี้เป็นรับออเดอร์อย่างเดียวแล้ว */
export const readIsOrderOnly = (database: DeviceDatabase): Promise<boolean> =>
  withLocalErrors(() =>
    database.transaction('r', database.state, database.registers, async () => {
      const { isOwnOrderOnly } = await readStations(database);
      return isOwnOrderOnly && !(await database.readState('shift'));
    }),
  );
