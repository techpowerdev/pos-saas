import { describe, expect, it } from 'vitest';
import { expectEverySize, SEEN_WITHIN_MS, startTwo, tickets } from './shared-tables-station.ts';

describe('ย้ายและรวมโต๊ะ', () => {
  it('ย้ายไปโต๊ะว่าง ทุกอย่างตามไป โต๊ะเดิมว่าง อีกเครื่องเห็นภายใน 5 วินาที และบิลใช้ชื่อโต๊ะใหม่', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.card(5).click();
    await first.button('ยกเลิก โซดา รอบที่ 1').click();
    await first.page.getByRole('dialog').getByText('สั่งผิด').click();
    await first.button('ยืนยันยกเลิกรายการ').click();
    await first.text('ยกเลิกรายการแล้ว').waitFor();
    await first.pick(5, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await second.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.pauseTaps();
    await first.startMoving(5, 3);
    await first.text('รอบที่ยังไม่สั่งตามไปด้วย').waitFor();
    // แตะรัว ๆ ได้ผลครั้งเดียว
    const from = Date.now();
    await first.button('ย้ายไปโต๊ะ 3').dblclick();
    await second.card(3, 'มีลูกค้า\\s*10.00').waitFor();
    expect(Date.now() - from).toBeLessThan(SEEN_WITHIN_MS);
    expect(tickets.moves).toEqual(['5 ไป 3']);
    for (const station of [first, second]) await station.card(5, 'ว่าง').waitFor();
    const detail = first.detail(3);
    await detail.getByText('ยกเลิกแล้ว', { exact: true }).waitFor();
    await detail.getByText('จากโต๊ะ 5').waitFor();
    await detail.getByRole('region', { name: 'ยังไม่สั่ง' }).getByText('1 โซดา').waitFor();

    await first.pick(3);
    await first.send(3);
    await first.startPaying(3, '22.00');
    await first.payCash('22.00');
    const [bill] = await first.orders();
    expect(bill?.table?.name).toBe('3');
    await second.card(3, 'ว่าง').waitFor();
    expect(tickets.left('3')).toEqual([]);
  }, 60_000);

  it('รวมกับโต๊ะที่มีลูกค้า เห็นยอดก่อนยืนยัน แล้วโต๊ะเดิมรับลูกค้าใหม่ได้โดยไม่ปนกัน', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.order(1, 'ปลาเส้น');
    await first.card(1, 'มีลูกค้า\\s*10.00').waitFor();
    await first.startMoving(5, 1);
    const confirm = first.detail(5);
    expect(await confirm.innerText()).toMatch(
      /โต๊ะ 1\s+10\.00\s+โต๊ะ 5\s+12\.00\s+รวมที่โต๊ะ 1\s+22\.00/,
    );
    await first.button('รวมเข้าโต๊ะ 1').click();
    await first.detail(1).getByText('จากโต๊ะ 5').waitFor();
    await second.card(1, 'มีลูกค้า\\s*22.00').waitFor();
    await second.order(5, 'ปลาเส้น');
    await first.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.startPaying(1, '22.00');
    await first.payCash('22.00');
    await second.card(1, 'ว่าง').waitFor();
    expect(tickets.left('5')).toEqual(['ปลาเส้น 1']);
    expect(tickets.moves).toEqual(['5 ไป 1']);
  }, 60_000);

  it('ไม่มีเน็ตก็ย้าย รวม และรับลูกค้าใหม่ที่โต๊ะเดิมได้ แล้วส่งเองโดยโต๊ะไม่กระโดดกลับ', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await first.order(1, 'ปลาเส้น');
    await second.card(1, 'มีลูกค้า\\s*10.00').waitFor();
    await first.setOnline(false);
    await first.text(/ไม่มีเน็ต โต๊ะของเครื่องอื่น/).waitFor();
    await first.move(5, 3);
    await first.merge(1, 3);
    await first.order(5, 'ปลาเส้น', 'ปลาเส้น');
    await second.order(3, 'โซดา');
    // ได้คำตอบก่อนงานถึงเซิร์ฟเวอร์ โต๊ะต้องอยู่ที่ซึ่งคนขายย้ายไป
    let isBlocked = true;
    await first.context.route('**/v1/sync/push', (route) =>
      isBlocked ? route.abort('connectionreset') : route.fallback(),
    );
    await first.setOnline(true);
    await first.text(/ไม่มีเน็ต โต๊ะของเครื่องอื่น/).waitFor({ state: 'hidden' });
    await first.card(3, 'มีลูกค้า\\s*34.00').waitFor();
    await first.card(5, 'มีลูกค้า\\s*20.00').waitFor();
    await first.card(1, 'ว่าง').waitFor();
    isBlocked = false;
    await second.card(3, 'มีลูกค้า\\s*34.00').waitFor({ timeout: 30_000 });
    await second.card(5, 'มีลูกค้า\\s*20.00').waitFor();
    await second.card(1, 'ว่าง').waitFor();
    await expect
      .poll(() => first.run('return database.state.get("sentMoves").then((row) => row ?? null);'))
      .toBe(null);
    await first.card(3, 'มีลูกค้า\\s*34.00').waitFor();
    expect(await first.page.getByText(/ไม่ได้อยู่ที่โต๊ะ/).count()).toBe(0);
  }, 90_000);

  it('สองเครื่องย้ายโต๊ะเดียวกันไปคนละที่ ถึงก่อนมีผล ทุกเครื่องเห็นที่เดียวกัน และเครื่องที่ไม่มีผลบอก', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await first.setOnline(false);
    await first.move(5, 2);
    await second.move(5, 3);
    await expect.poll(() => tickets.moves).toEqual(['5 ไป 3']);
    await first.setOnline(true);
    await first
      .text('โต๊ะ 5 ไม่ได้อยู่ที่โต๊ะ 2 เพราะเครื่องอื่นย้ายหรือคิดเงิน ตอนนี้อยู่ที่โต๊ะ 3')
      .waitFor({ timeout: 30_000 });
    for (const station of [first, second]) {
      await station.card(3, 'มีลูกค้า\\s*12.00').waitFor();
      await station.card(2, 'ว่าง').waitFor();
    }
    expect(tickets.moves).toEqual(['5 ไป 3', '5 ไป 2 ไม่มีผล']);
    await first.button('รับทราบ').click();
    await first.text(/ไม่ได้อยู่ที่โต๊ะ 2/).waitFor({ state: 'hidden' });
  }, 60_000);

  it('โต๊ะที่รวมมาก่อนแล้วตามบิลหลักกลับไปด้วย เมื่อการรวมครั้งหลังไม่มีผล', async () => {
    const [first, second] = await startTwo();
    await first.order(3, 'โซดา');
    await first.order(5, 'โซดา');
    await first.order(1, 'ปลาเส้น');
    await first.merge(3, 5);
    await second.card(5, 'มีลูกค้า\\s*24.00').waitFor();
    await second.card(1, 'มีลูกค้า').waitFor();
    await first.setOnline(false);
    await first.merge(5, 1);
    await second.move(5, 2);
    await expect.poll(() => tickets.moves).toEqual(['3 ไป 5', '5 ไป 2']);
    await first.setOnline(true);
    await first.text(/^โต๊ะ 5 ไม่ได้อยู่ที่โต๊ะ 1 .*ตอนนี้อยู่ที่โต๊ะ 2$/).waitFor({ timeout: 30_000 });
    for (const station of [first, second]) {
      await station.card(2, 'มีลูกค้า\\s*24.00').waitFor();
      await station.card(1, 'มีลูกค้า\\s*10.00').waitFor();
    }
    expect(tickets.moves).toEqual(['3 ไป 5', '5 ไป 2', '5 ไป 1 ไม่มีผล']);
  }, 60_000);

  it.each([
    { draftAt: 5, foundAt: 1 },
    { draftAt: 1, foundAt: 3 },
  ])(
    'การย้ายไม่มีผล จอบอกว่ารอบที่ยังไม่สั่งของโต๊ะ $draftAt ไปอยู่ที่โต๊ะ $foundAt',
    async ({ draftAt, foundAt }) => {
      const [first, second] = await startTwo();
      await first.order(5, 'โซดา');
      if (draftAt === 5) await first.order(1, 'โซดา');
      await second.card(5, 'มีลูกค้า').waitFor();
      await first.pick(draftAt, 'ปลาเส้น');
      await first.button('หน้าโต๊ะ').click();
      await first.pauseTaps();
      await first.setOnline(false);
      await first.merge(5, 1);
      await second.move(5, 3);
      await expect.poll(() => tickets.moves).toEqual(['5 ไป 3']);
      await first.setOnline(true);
      await first
        .text(new RegExp(`ตอนนี้อยู่ที่โต๊ะ 3 รอบที่ยังไม่สั่งอยู่ที่โต๊ะ ${foundAt} ตรวจว่า`))
        .waitFor({ timeout: 40_000 });
    },
    90_000,
  );

  it('คำตอบของการส่งหาย ระหว่างนั้นเห็นที่ซึ่งย้ายไป แล้วกลับมาตรงกับเซิร์ฟเวอร์เอง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await expect.poll(async () => (await first.pending()).length).toBe(0);
    await first.setOnline(false);
    await first.move(5, 2);
    await second.move(5, 3);
    let isLost = true;
    first.api.beforePushReply = async () => !isLost;
    await first.setOnline(true);
    await expect.poll(() => tickets.moves.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    isLost = false;
    await first.card(3, 'มีลูกค้า\\s*12.00').waitFor({ timeout: 30_000 });
    await first.card(2, 'ว่าง').waitFor();
    // การส่งซ้ำเว้นห่างขึ้นทุกครั้ง
    await first.text(/โต๊ะ 5 ไม่ได้อยู่ที่โต๊ะ 2/).waitFor({ timeout: 40_000 });
  }, 90_000);

  it('โต๊ะที่เครื่องอื่นกำลังคิดเงินย้ายไม่ได้และรวมเข้าไปไม่ได้', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await first.order(1, 'โซดา');
    await first.order(2, 'ปลาเส้น');
    await second.card(2, 'มีลูกค้า').waitFor();
    await first.startMoving(1, 5);
    await second.startPaying(5, '12.00');
    // จองหลังแตะปลายทางแล้ว ต้องเลือกใหม่
    await first.text('โต๊ะ 5 เพิ่งเปลี่ยนที่เครื่องอื่น เลือกโต๊ะอีกครั้ง').waitFor();
    const paying = first.destination(1, 5, 'กำลังคิดเงิน\\s*12.00\\s*ที่ จุด 2');
    expect(await paying.getAttribute('aria-disabled')).toBe('true');
    await paying.click({ force: true });
    expect(await first.button('รวมเข้าโต๊ะ 5').count()).toBe(0);
    await first.pauseTaps();
    await first.button('ไม่ย้าย').click();
    await first.pauseTaps();
    await first.card(5).click();
    await first.text('กำลังคิดเงินที่ จุด 2').waitFor();
    expect(await first.button('ย้ายโต๊ะ').count()).toBe(0);
    expect(tickets.moves).toEqual([]);
  }, 60_000);

  it('อีกเครื่องสั่งเพิ่มที่ปลายทางขณะยืนยัน ยอดบนจอเปลี่ยนตาม และโต๊ะที่เพิ่งมีลูกค้าต้องเลือกใหม่', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.order(1, 'ปลาเส้น');
    await first.card(1, 'มีลูกค้า').waitFor();
    await first.startMoving(5, 1);
    await second.order(1, 'ปลาเส้น');
    await first.detail(5).getByText('32.00').waitFor();
    await first.button('เลือกโต๊ะอื่น').click();
    await first.pauseTaps();
    await first.destination(5, 3).click();
    await first.button('ย้ายไปโต๊ะ 3').waitFor();
    await second.order(3, 'โซดา');
    await first.text('โต๊ะ 3 เพิ่งเปลี่ยนที่เครื่องอื่น เลือกโต๊ะอีกครั้ง').waitFor();
    expect(await first.button('ย้ายไปโต๊ะ 3').count()).toBe(0);
  }, 60_000);

  it('กำลังเลือกอาหารให้โต๊ะที่อีกเครื่องเพิ่งย้าย รอบนั้นเข้าบิลเดิมที่โต๊ะใหม่', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await second.pick(5, 'ปลาเส้น');
    await first.move(5, 3);
    await expect.poll(() => tickets.moves).toEqual(['5 ไป 3']);
    await second.run('await sync.pollTicketsNow();');
    await second.button(/^สั่งเข้าโต๊ะ 5\s*\d/).click();
    await second.text('สั่งเข้าโต๊ะ 3 แล้ว').waitFor();
    for (const station of [first, second]) {
      await station.card(3, 'มีลูกค้า\\s*22.00').waitFor();
      await station.card(5, 'ว่าง').waitFor();
    }
  }, 60_000);

  it('โต๊ะที่มีแต่รอบที่ยังไม่สั่งย้ายและรวมในเครื่องเดียว ไม่ส่งงาน', async () => {
    const [first] = await startTwo();
    await first.pick(5, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await first.pauseTaps();
    await first.move(5, 3);
    await first.card(3, 'ยังไม่สั่ง').waitFor();
    await first.order(1, 'ปลาเส้น');
    await first.merge(3, 1);
    expect((await first.where()).tickets).toEqual([
      { table: '1', draft: ['โซดา 1'], items: ['ปลาเส้น 1'] },
    ]);
    expect(tickets.moves).toEqual([]);
  }, 60_000);

  it('เครื่องรับออเดอร์ย้ายโต๊ะได้', async () => {
    const [first, phone] = await startTwo({ orderOnly: 2 });
    await phone.order(5, 'โซดา');
    await phone.page.setViewportSize({ width: 360, height: 800 });
    await phone.move(5, 3);
    await phone.button('ทุกโต๊ะ').click();
    await phone.card(5, 'ว่าง').waitFor();
    await first.card(3, 'มีลูกค้า\\s*12.00').waitFor();
  }, 60_000);

  it('รวมแล้วส่วนลดของทั้งสองโต๊ะถูกล้าง ย้ายอย่างเดียวส่วนลดยังอยู่', async () => {
    const [first] = await startTwo();
    await first.order(5, 'โซดา');
    await first.order(1, 'ปลาเส้น');
    const discounts = () =>
      first.run(`const { tickets } = await sync.readTables(database);
        return Object.fromEntries(tickets.map(({ tableName, bill }) => [tableName, bill?.discount ?? null]));`);
    const discount = { type: 'percent', valueBp: 1000 };
    await first.run(`for (const row of await database.tickets.toArray()) {
      const { items } = (await sync.readTables(database)).tickets.find(({ id }) => id === row.id);
      const bill = { ...sync.EMPTY_CART, lines: sync.mergeOrdered(items), discount: ${JSON.stringify(discount)} };
      await database.tickets.put({ ...row, bill });
    }`);
    await first.move(5, 3);
    expect(await discounts()).toEqual({ 1: discount, 3: discount });
    await first.startMoving(3, 1);
    await first.text('ส่วนลดที่ใส่ไว้จะถูกล้าง').waitFor();
    await first.button('รวมเข้าโต๊ะ 1').click();
    await first.text('รวมโต๊ะ 3 เข้าโต๊ะ 1 แล้ว').waitFor();
    expect(await discounts()).toEqual({ 1: null });
  }, 60_000);
});

it('หน้าย้ายและรวมโต๊ะไม่ล้นจอและเข้าถึงได้', async () => {
  const [first, second] = await startTwo();
  await first.order(5, 'โซดา', 'ปลาเส้น');
  await first.order(1, 'โซดา');
  await second.order(2, 'โซดา');
  await second.startPaying(2, '12.00');
  await first.card(2, 'กำลังคิดเงิน').waitFor();
  await first.card(5).click();
  await first.pauseTaps();
  await first.button('ย้ายโต๊ะ').click();
  await expectEverySize(first, 'move-pick');
  await first.destination(5, 3).click();
  await expectEverySize(first, 'move-free');
  await first.pauseTaps();
  await first.button('เลือกโต๊ะอื่น').click();
  await first.pauseTaps();
  await first.destination(5, 1).click();
  await expectEverySize(first, 'move-merge');
  await first.pauseTaps();
  await first.button('รวมเข้าโต๊ะ 1').click();
  await first.detail(1).getByText('จากโต๊ะ 5').waitFor();
  await expectEverySize(first, 'merged');
}, 120_000);
