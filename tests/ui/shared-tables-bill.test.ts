import { describe, expect, it } from 'vitest';
import { expectEverySize, Station, startTwo, tickets } from './shared-tables-station.ts';

const sumOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

describe('แยกบิล', () => {
  it('แยกตามรายการจนครบ ได้บิลคนละใบ ยอดรวมเท่าเดิม ทุกชิ้นถูกคิดเงินครั้งเดียว แล้วโต๊ะว่าง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'โซดา', 'ปลาเส้น');
    await first.order(5, 'โซดา', 'นมกล่องจืด');
    await first.startSplit(5);
    const panel = first.splitting(5);
    await panel.getByText('มี 3 ชิ้นละ 12.00').waitFor();
    expect(await first.button('คิดเงินบิลนี้ 0.00').isDisabled()).toBe(true);
    await first.choose(5, 'โซดา', 'ปลาเส้น');
    expect(await panel.innerText()).toMatch(/เหลือที่โต๊ะ\s+37\.50/);
    await first.paySplit('22.00');
    const closed = first.page.getByRole('region', { name: 'ปิดบิลแล้ว' });
    expect(await closed.innerText()).toMatch(/ยังไม่จ่าย\s+37\.50/);
    await second.card(5, 'มีลูกค้า\\s*37.50').waitFor();

    await first.splitNext();
    await first.choose(5, 'โซดา', 'โซดา');
    await first.paySplit('24.00');
    await first.splitNext();
    await first.choose(5, 'นมกล่องจืด');
    await first.paySplit('13.50');
    expect(await first.button('แยกบิลคนต่อไป').count()).toBe(0);
    await second.card(5, 'ว่าง').waitFor();

    const bills = await first.orders();
    expect(bills.map(({ totalSatang }) => totalSatang)).toEqual([2200, 2400, 1350]);
    expect(new Set(bills.map(({ document }) => document.docNo)).size).toBe(3);
    const paid = bills.flatMap(({ ticketItems = [] }) => ticketItems);
    for (const { id, qtyMilli, line, orderedAt } of tickets.items.values()) {
      const rows = paid.filter(({ itemId }) => itemId === id);
      expect(sumOf(rows.map((row) => row.qtyMilli))).toBe(qtyMilli);
      expect(rows.every(({ orderedMilli }) => orderedMilli === qtyMilli)).toBe(true);
      expect(rows.every(({ productId }) => productId === line.productId)).toBe(true);
      expect(rows.every((row) => row.orderedAt === orderedAt)).toBe(true);
    }
    expect(tickets.left('5')).toEqual([]);
    // เซิร์ฟเวอร์ตัดสต๊อกตามแถวของบิล
    const sold = (name: string) =>
      sumOf(
        bills.flatMap(({ lines }) => lines.filter((l) => l.name === name)).map((l) => l.qtyMilli),
      );
    expect(['โซดา', 'ปลาเส้น', 'นมกล่องจืด'].map(sold)).toEqual([3000, 1000, 1000]);
  }, 90_000);

  it('ปิดแอประหว่างบิลที่แยก กลับมาที่บิลเดิม จ่ายแล้วเห็นเฉพาะที่ยังไม่จ่าย และสั่งเพิ่มได้', async () => {
    const [first] = await startTwo();
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.startSplit(5);
    await first.choose(5, 'โซดา');
    await first.button('คิดเงินบิลนี้ 12.00').click();
    await first.button('รับเงิน 12.00').waitFor();
    await first.page.reload();
    await first.enter();
    await first.button('รับเงิน 12.00').waitFor();
    await first.pauseTaps();
    await first.payCash('12.00');
    await first.page.reload();
    await first.enter();
    await first.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.order(5, 'โซดา');
    await first.startSplit(5);
    await first.choose(5, 'โซดา', 'ปลาเส้น');
    await first.paySplit('22.00');
    await first.button('กลับไปหน้าโต๊ะ').click();
    await first.card(5, 'ว่าง').waitFor();
    await expect.poll(() => tickets.left('5')).toEqual([]);
  }, 60_000);

  it('โต๊ะที่รวมกันแยกตามโต๊ะเดิมได้ในแตะเดียว', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.order(1, 'โซดา');
    await first.merge(5, 1);
    await first.startSplit(1);
    await first.button('เลือกทั้งหมดของโต๊ะ 5').click();
    await first.paySplit('22.00');
    await first.splitNext();
    await first.choose(1, 'โซดา');
    await first.paySplit('12.00');
    await second.card(1, 'ว่าง').waitFor();
    const bills = await first.orders();
    expect(bills.map(({ table }) => table?.name)).toEqual(['1', '1']);
  }, 60_000);

  it('ไม่มีเน็ตแยกบิลได้หลังยืนยันทุกบิล แล้วส่งเองโดยไม่มีรายการค้าง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await first.setOnline(false);
    await first.order(5, 'ปลาเส้น');
    await first.startSplit(5);
    const payOffline = async (name: string, total: string) => {
      await first.choose(5, name);
      await first.button(`คิดเงินบิลนี้ ${total}`).click();
      await first.page.getByText(`โต๊ะ 5 ยอด ${total}`).waitFor();
      await first.pauseTaps();
      await first.button('ถามแล้ว คิดเงินต่อ').click();
      await first.button(`รับเงิน ${total}`).waitFor();
      await first.pauseTaps();
      await first.payCash(total);
      await first.pauseTaps();
    };
    await payOffline('โซดา', '12.00');
    await first.splitNext();
    await payOffline('ปลาเส้น', '10.00');
    await first.setOnline(true);
    await second.card(5, 'ว่าง').waitFor({ timeout: 30_000 });
    expect(tickets.left('5')).toEqual([]);
  }, 60_000);

  it('อีกเครื่องยกเลิกรายการที่เลือก จอปรับและบอก ส่วนรายการที่สั่งเพิ่มไม่ขัดจังหวะการรับเงิน', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'โซดา');
    await first.order(5, 'ปลาเส้น');
    await second.card(5, 'มีลูกค้า\\s*34.00').waitFor();
    await first.startSplit(5);
    await first.choose(5, 'โซดา', 'โซดา');
    await second.card(5).click();
    await second.button('ยกเลิก โซดา รอบที่ 1').click();
    await second.page.getByRole('dialog').getByText('สั่งผิด').click();
    await second.button('ยืนยันยกเลิกรายการ').click();
    await first.text('จำนวนถูกลดแล้ว').waitFor();
    // ใส่รายการไว้ก่อนโต๊ะถูกจอง จึงกดสั่งได้ระหว่างที่อีกเครื่องคิดเงิน
    await second.pauseTaps();
    await second.button('หน้าโต๊ะ').or(second.card(5)).first().waitFor();
    if ((await second.card(5).count()) === 0) await second.button('หน้าโต๊ะ').click();
    await second.pick(5, 'นมกล่องจืด');
    await first.button('คิดเงินบิลนี้ 12.00').click();
    await first.button('รับเงิน 12.00').waitFor();
    await first.pauseTaps();
    await second.send(5);
    await first.run('await sync.pollTicketsNow();');
    expect(await first.page.getByRole('dialog').count()).toBe(0);
    await first.payCash('12.00');
    await second.card(5, 'มีลูกค้า\\s*23.50').waitFor();
  }, 60_000);

  it('ส่วนลดใส่แยกในแต่ละบิล ส่วนลดของทั้งโต๊ะถูกล้างและจอบอก', async () => {
    const [first] = await startTwo();
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น');
    const giveDiscount = async (total: string) => {
      await first.button(/^ส่วนลด/).click();
      await first.page.getByRole('dialog').getByRole('button', { name: '5 %' }).click();
      await first.button(/^ลด .* เหลือ/).click();
      await first.button(`รับเงิน ${total}`).waitFor();
      await first.pauseTaps();
    };
    const payOne = async () => {
      await first.choose(5, 'ปลาเส้น');
      await first.button('คิดเงินบิลนี้ 10.00').click();
      await first.button('รับเงิน 10.00').waitFor();
      await first.pauseTaps();
      await giveDiscount('9.50');
      await first.payCash('9.50');
      await first.pauseTaps();
    };
    await first.startPaying(5, '20.00');
    await giveDiscount('19.00');
    await first.button('หน้าโต๊ะ').click();
    await first.card(5).waitFor();
    await first.pauseTaps();
    await first.startSplit(5);
    await first.text('ส่วนลดที่ใส่ไว้ทั้งโต๊ะจะถูกล้าง').waitFor();
    await payOne();
    await first.splitNext();
    await payOne();
    expect((await first.orders()).map(({ totalSatang }) => totalSatang)).toEqual([950, 950]);
  }, 90_000);

  it('หารเท่ากัน รับทีละคน เงินทอนเป็นของคนนั้น เปลี่ยนจำนวนคนได้ แม้ปิดแอประหว่างทาง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'โซดา', 'โซดา', 'ปลาเส้น', 'นมกล่องจืด');
    await first.startSplit(5);
    const panel = first.splitting(5);
    await panel.getByText('หารเท่ากัน', { exact: true }).click();
    await first.button('เพิ่มจำนวน คน').click();
    expect(await panel.innerText()).toMatch(
      /คนที่ 1\s+20\.00\s+คนที่ 2\s+20\.00\s+คนที่ 3\s+19\.50\s+รวม\s+59\.50/,
    );
    await first.button('รับเงินทีละคน 59.50').click();
    await first.button('รับเงิน 59.50').click();
    await first.pauseTaps();
    const due = first.page.getByRole('status', { name: 'ยอดที่ต้องรับ' });
    const person = (name: string) => first.page.getByRole('heading', { name }).waitFor();
    await person('คนที่ 1 จาก 3');
    expect(await due.innerText()).toBe('20.00');
    await first.button('5').click();
    await first.text('ใส่ให้ครบยอดของคนนี้ 20.00').waitFor();
    await first.button('100').click();
    await first.text('เงินทอนคนนี้').waitFor();
    await first.button('รับ 20.00').dblclick();
    await person('คนที่ 2 จาก 3');
    await first.text(/^รับเงินสดแล้ว ทอน/).waitFor();
    await first.text('เหลือทั้งบิล 39.50').waitFor();
    // มีคนมาช่วยจ่ายเพิ่ม
    await first.button('เพิ่มจำนวน คนที่ยังไม่จ่าย').click();
    await person('คนที่ 2 จาก 4');
    expect(await due.innerText()).toBe('14.00');

    await first.page.reload();
    await first.enter();
    await first.text('ยอดที่เหลือ').waitFor();
    await first.pauseTaps();
    await first.button('หารที่เหลือเท่ากัน').click();
    await person('คนที่ 2 จาก 3');
    await first.page.getByText('โอน', { exact: true }).click();
    await first.button('เห็นเงินเข้าแล้ว รับ 20.00').dblclick();
    await person('คนที่ 3 จาก 3');
    await first.pauseTaps();
    expect(await due.innerText()).toBe('19.50');
    await first.button('20').click();
    await first.button('ปิดบิล').click();
    const closed = first.page.getByRole('region', { name: 'ปิดบิลแล้ว' });
    await closed.waitFor();
    expect(await closed.innerText()).toMatch(/เงินทอน\s+0\.50/);
    const [bill, ...others] = await first.orders();
    expect(others).toEqual([]);
    expect(bill?.payments.map(({ amountSatang }) => amountSatang)).toEqual([2000, 2000, 1950]);
    await second.card(5, 'ว่าง').waitFor();
  }, 90_000);

  it('เครื่องรับออเดอร์ไม่มีปุ่มแยกบิล และรอบที่ยังไม่สั่งต้องสั่งก่อน', async () => {
    const [first, phone] = await startTwo({ orderOnly: 2 });
    await phone.order(5, 'โซดา');
    await phone.card(5).click();
    await phone.detail(5).getByRole('button', { name: 'ย้ายโต๊ะ' }).waitFor();
    expect(await phone.button('แยกบิล').count()).toBe(0);
    await first.card(5, 'มีลูกค้า').waitFor();
    await first.pick(5, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await first.card(5).click();
    await first.button('สั่งต่อ').waitFor();
    expect(await first.button('แยกบิล').count()).toBe(0);
  }, 60_000);
});

describe('ค่าบริการ', () => {
  const Charged = { serviceChargeBp: 1000 };

  it('บวกในบิลของโต๊ะให้เอง ไม่เปลี่ยนตามเจ้าของหรือเมื่อเปิดแอปใหม่ และบิลหน้าร้านไม่คิด', async () => {
    const first = await Station.start(1, 'ฝน', { ...Charged, registerCount: 1 });
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.text('ยอดยังไม่รวมค่าบริการ 10%').waitFor();
    await first.askToPay(5, '22.00');
    await first.button('รับเงิน 24.20').waitFor();
    await first.setServiceCharge(500);
    await first.button('รับเงิน 24.20').waitFor();
    await first.page.reload();
    await first.enter();
    await first.text('ค่าบริการ 10%').waitFor();
    await first.pauseTaps();
    await first.payCash('24.20');
    await first.button('ดูใบเสร็จ').click();
    await first.dialog('ใบเสร็จ').getByText('ค่าบริการ 10%').waitFor();
    await first.dialog('ใบเสร็จ').getByRole('button', { name: 'ปิด', exact: true }).click();
    await first.button('กลับไปหน้าโต๊ะ').click();
    await first.pauseTaps();

    await first.button('ขายหน้าร้าน').click();
    await first.pauseTaps();
    await first.page
      .getByRole('region', { name: 'สินค้า' })
      .getByRole('button', { name: 'โซดา' })
      .click();
    await first.payCash('12.00');
    const [atTable, atCounter] = await first.orders();
    expect(atTable).toMatchObject({ serviceChargeBp: 1000, serviceChargeSatang: 220 });
    expect(atCounter).toMatchObject({ serviceChargeBp: 0, totalSatang: 1200 });
  }, 60_000);

  it('กดไม่คิดได้ทั้งก่อนและหลังลดราคา กดกลับได้ และจำไว้เมื่อเปิดแอปใหม่', async () => {
    const first = await Station.start(1, 'ฝน', { ...Charged, registerCount: 1 });
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น');
    await first.askToPay(5, '20.00');
    await first.button('รับเงิน 22.00').waitFor();
    await first.pauseTaps();
    await first.button('ไม่คิดค่าบริการ 10%').dblclick();
    await first.button('รับเงิน 20.00').waitFor();
    await first.pauseTaps();
    await first.button('กลับมาคิดค่าบริการ 10%').click();
    await first.button('รับเงิน 22.00').waitFor();
    await first.pauseTaps();
    await first.button(/^ส่วนลด/).click();
    await first.dialog('ส่วนลดทั้งบิล').getByRole('button', { name: '5 %' }).click();
    await first.button(/^ลด .* เหลือ 19.00/).click();
    await first.button('รับเงิน 20.90').waitFor();
    await first.pauseTaps();
    await first.button('ไม่คิดค่าบริการ 10%').click();
    await first.button('รับเงิน 19.00').waitFor();
    // ค่าบริการไม่ทำให้ต้องขออนุมัติส่วนลดใหม่
    expect(await first.text('ต้องให้เจ้าของอนุมัติ').count()).toBe(0);
    await first.page.reload();
    await first.enter();
    await first.button('รับเงิน 19.00').waitFor();
    await first.pauseTaps();
    await first.payCash('19.00');
    expect(await first.orders()).toMatchObject([
      { serviceChargeBp: 0, waivedServiceChargeBp: 1000, totalSatang: 1900 },
    ]);
  }, 60_000);

  it('จอเตือนตอนไม่มีเน็ตบอกยอดที่หักส่วนลดค้างไว้แล้ว ตรงกับหน้าคิดเงิน', async () => {
    const [first] = await startTwo(Charged);
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น');
    await first.askToPay(5, '20.00');
    await first.button('รับเงิน 22.00').waitFor();
    await first.pauseTaps();
    await first.button(/^ส่วนลด/).click();
    await first.dialog('ส่วนลดทั้งบิล').getByRole('button', { name: '5 %' }).click();
    await first.button(/^ลด .* เหลือ 19.00/).click();
    await first.button('รับเงิน 20.90').waitFor();
    await first.pauseTaps();
    await first.button('หน้าโต๊ะ').click();
    await first.pauseTaps();
    await first.setOnline(false);
    await first.askToPay(5, '20.00');
    await first.text('ยอด 20.90').waitFor();
    await first.pauseTaps();
    await first.button('ถามแล้ว คิดเงินต่อ').click();
    await first.button('รับเงิน 20.90').waitFor();
    await first.pauseTaps();
    await first.button('หน้าโต๊ะ').click();
    await first.pauseTaps();
    // แยกตามรายการล้างส่วนลดของทั้งโต๊ะ
    await first.startSplit(5);
    await first.choose(5, 'ปลาเส้น');
    await first.button('คิดเงินบิลนี้ 11.00').click();
    await first.text('ยอด 11.00').waitFor();
  }, 60_000);

  it('บันทึกไม่คิดไม่สำเร็จ ยอดไม่เปลี่ยน แล้วลองใหม่ได้', async () => {
    const first = await Station.start(1, 'ฝน', { ...Charged, registerCount: 1 });
    await first.order(5, 'ปลาเส้น');
    await first.askToPay(5, '10.00');
    await first.button('รับเงิน 11.00').waitFor();
    await first.pauseTaps();
    await first.page.evaluate(() => {
      const { put } = IDBObjectStore.prototype;
      Object.assign(globalThis, {
        repairSaving: () => Object.assign(IDBObjectStore.prototype, { put }),
      });
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('', 'QuotaExceededError');
      };
    });
    await first.button('ไม่คิดค่าบริการ 10%').click();
    await first.dialog('ยังไม่ได้เปลี่ยนค่าบริการ').waitFor();
    await first.page.evaluate(() =>
      (globalThis as unknown as { repairSaving(): void }).repairSaving(),
    );
    await first.dialog('ยังไม่ได้เปลี่ยนค่าบริการ').getByRole('button', { name: 'ลองใหม่' }).click();
    await first.button('รับเงิน 10.00').waitFor();
  }, 60_000);

  it('แยกบิลและหารเท่ากันรวมค่าบริการ บิลที่มีสินค้ายกเว้น VAT ไม่คิดและบอกเหตุผล', async () => {
    const [first] = await startTwo(Charged);
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น', 'ปลาเส้น', 'ไข่ไก่ (ฟอง)');
    await first.startSplit(5);
    await first.choose(5, 'ปลาเส้น');
    await first.text('ยอดบนปุ่มรวมค่าบริการ 10% แล้ว').waitFor();
    await first.paySplit('11.00');
    await first.splitNext();
    await first.choose(5, 'ไข่ไก่ (ฟอง)');
    await first.button('คิดเงินบิลนี้ 5.00').click();
    await first.text('ไม่คิดค่าบริการ 10% เพราะบิลนี้มีสินค้ายกเว้น VAT').waitFor();
    expect(await first.button('ไม่คิดค่าบริการ 10%').count()).toBe(0);
    await first.pauseTaps();
    await first.payCash('5.00');
    await first.pauseTaps();
    await first.splitNext();
    const panel = first.splitting(5);
    await panel.getByText('หารเท่ากัน', { exact: true }).click();
    expect(await panel.innerText()).toMatch(/คนที่ 1\s+11\.00\s+คนที่ 2\s+11\.00\s+รวม\s+22\.00/);
    await first.button('รับเงินทีละคน 22.00').click();
    await first.button('ไม่คิดค่าบริการ 10%').waitFor();
    await first.pauseTaps();
    await first.button('รับเงิน 22.00').click();
    await first.pauseTaps();
    for (const label of ['รับ 11.00', 'ปิดบิล']) {
      await first.button('พอดี').click();
      await first.button(label).click();
      await first.pauseTaps();
      // รับเงินบางส่วนแล้ว ค่าบริการเปลี่ยนไม่ได้ แม้หน้าอื่นที่เปิดค้างสั่งมา
      if (label === 'รับ 11.00') {
        expect(await first.button('ไม่คิดค่าบริการ 10%').count()).toBe(0);
        const waive = `const table = await database.readState('cartTable');
          return sync.waiveServiceCharge(database, table, true).then(() => '', (e) => e.code);`;
        expect(await first.run(waive)).toBe('cart_has_payments');
      }
    }
    await first.page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
    const bills = await first.orders();
    expect(bills.map(({ totalSatang }) => totalSatang)).toEqual([1100, 500, 2200]);
    expect(bills[1]).not.toHaveProperty('waivedServiceChargeBp');
    expect(bills[2]?.payments.map(({ amountSatang }) => amountSatang)).toEqual([1100, 1100]);
  }, 90_000);

  it('สองเครื่องที่ไม่มีเน็ตแยกจ่ายของเหมือนกันจากคนละรอบ โต๊ะว่างในทุกเครื่อง', async () => {
    const [first, second] = await startTwo(Charged);
    await first.order(5, 'โซดา');
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า\\s*24.00').waitFor();
    for (const station of [first, second]) await station.setOnline(false);
    for (const station of [first, second]) {
      await station.startSplit(5);
      await station.choose(5, 'โซดา');
      await station.button('คิดเงินบิลนี้ 13.20').click();
      await station.text('ยอด 13.20').waitFor();
      await station.pauseTaps();
      await station.button('ถามแล้ว คิดเงินต่อ').click();
      await station.button('รับเงิน 13.20').waitFor();
      await station.pauseTaps();
      await station.payCash('13.20');
      await station.pauseTaps();
      await station.button('กลับไปหน้าโต๊ะ').click();
    }
    for (const station of [first, second]) await station.setOnline(true);
    for (const station of [first, second]) await station.card(5, 'ว่าง').waitFor();
    expect(tickets.left('5')).toEqual([]);
    expect(new Set(tickets.settlements.map(({ itemId }) => itemId)).size).toBe(2);
  }, 90_000);

  it('แยกจ่ายจนเหลือแต่ของ 0 บาท จอบอกว่าโต๊ะยังไม่ว่าง แล้วปิดด้วยบิล 0 บาทได้', async () => {
    const options = { ...Charged, registerCount: 1, freeProduct: 'ทิชชูม้วน' };
    const first = await Station.start(1, 'ฝน', options);
    await first.order(5, 'โซดา', 'ทิชชูม้วน', 'ทิชชูม้วน');
    await first.startSplit(5);
    await first.choose(5, 'โซดา');
    await first.paySplit('13.20');
    await first.text('เหลือของราคา 0 บาท 2 รายการ').waitFor();
    await expectEverySize(first, 'free-left');
    await first.pauseTaps();
    await first.splitNext();
    await first.choose(5, 'ทิชชูม้วน', 'ทิชชูม้วน');
    await first.button('คิดเงินบิลนี้ 0.00').click();
    await first.button('รับเงิน 0.00').click();
    await first.pauseTaps();
    await first.button('ปิดบิล').click();
    await first.page.getByRole('region', { name: 'ปิดบิลแล้ว' }).waitFor();
    expect(await first.text('โต๊ะยังไม่ว่าง').count()).toBe(0);
    await first.pauseTaps();
    await first.button('กลับไปหน้าโต๊ะ').click();
    await first.card(5, 'ว่าง').waitFor();
    expect((await first.orders()).map(({ totalSatang }) => totalSatang)).toEqual([1320, 0]);
  }, 90_000);

  it('หน้าที่มีค่าบริการไม่ล้นจอและเข้าถึงได้', async () => {
    const [first] = await startTwo(Charged);
    await first.order(5, 'โซดา', 'ปลาเส้น', 'ไข่ไก่ (ฟอง)');
    await expectEverySize(first, 'charge-board');
    await first.startSplit(5);
    await first.choose(5, 'โซดา');
    await expectEverySize(first, 'charge-split');
    await first.pauseTaps();
    await first.button('คิดเงินบิลนี้ 13.20').click();
    await first.button('รับเงิน 13.20').waitFor();
    await expectEverySize(first, 'charge-pay');
    await first.pauseTaps();
    await first.button('ไม่คิดค่าบริการ 10%').click();
    await first.button('รับเงิน 12.00').waitFor();
    await expectEverySize(first, 'charge-waived');
    await first.pauseTaps();
    await first.button('กลับมาคิดค่าบริการ 10%').click();
    await first.button('รับเงิน 13.20').click();
    await expectEverySize(first, 'charge-payment');
    await first.pauseTaps();
    await first.button('กลับไปที่บิล').click();
    await first.button('หน้าโต๊ะ').click();
    await first.pauseTaps();
    await first.startSplit(5);
    await first.choose(5, 'ไข่ไก่ (ฟอง)');
    await first.button('คิดเงินบิลนี้ 5.00').click();
    await first.text('เพราะบิลนี้มีสินค้ายกเว้น VAT').waitFor();
    await expectEverySize(first, 'charge-exempt');
  }, 120_000);
});

it('หน้าแยกบิลไม่ล้นจอและเข้าถึงได้', async () => {
  const [first] = await startTwo();
  await first.order(5, 'โซดา', 'โซดา', 'ปลาเส้น');
  await first.order(1, 'นมกล่องจืด');
  await first.merge(5, 1);
  await first.startSplit(1);
  await first.choose(1, 'โซดา');
  await expectEverySize(first, 'split-items');
  await first.paySplit('12.00');
  await expectEverySize(first, 'split-closed');
  await first.splitNext();
  await first.splitting(1).getByText('หารเท่ากัน', { exact: true }).click();
  await first.button('เพิ่มจำนวน คน').click();
  await expectEverySize(first, 'split-people');
  await first.pauseTaps();
  await first.button('รับเงินทีละคน 35.50').click();
  await first.button('รับเงิน 35.50').click();
  await first.pauseTaps();
  await first.button('50').click();
  await first.button('รับ 12.00').click();
  await first.page.getByRole('heading', { name: 'คนที่ 2 จาก 3' }).waitFor();
  await expectEverySize(first, 'split-payment');
}, 120_000);
