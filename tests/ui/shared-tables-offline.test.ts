import { describe, expect, it } from 'vitest';
import { FakeApi } from './fake-api.ts';
import { FakeTickets } from './fake-tickets.ts';
import { Station, startTwo, tickets } from './shared-tables-station.ts';

describe('คำขอหรือคำตอบมาช้า', () => {
  it('คำตอบของการส่งหายแล้วเครื่องอื่นจ่าย รายการที่จ่ายแล้วไม่ค้างและไม่ถูกเก็บเงินซ้ำ', async () => {
    const [first, second] = await startTwo();
    let isLost = true;
    first.api.beforePushReply = async () => !isLost;
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า\\s*12.00').waitFor();
    await second.startPaying(5, '12.00');
    await second.payCash('12.00');
    await expect.poll(() => tickets.left('5')).toEqual([]);
    // ถามโต๊ะอย่างน้อยหนึ่งรอบระหว่างที่ยังไม่รู้ว่าเซิร์ฟเวอร์รับแล้ว
    await first.page.waitForTimeout(4000);
    expect((await first.pending()).map(({ type }) => type)).toEqual(['ticket.order']);
    // สั่งเพิ่มในโต๊ะเดิมก่อนรู้ว่ารอบแรกจ่ายแล้ว
    await first.order(5, 'ปลาเส้น');
    isLost = false;
    await expect.poll(async () => (await first.pending()).length, { timeout: 30_000 }).toBe(0);
    await first.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await second.button('กลับไปหน้าโต๊ะ').click();
    await second.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.startPaying(5, '10.00');
    await first.payCash('10.00');
    await second.card(5, 'ว่าง').waitFor();
    expect(tickets.left('5')).toEqual([]);
  }, 60_000);

  it('คำขอถามโต๊ะค้างจนรอบใหม่ถูกจ่ายที่เครื่องอื่น โต๊ะกลับมาว่างเอง', async () => {
    const [first, second] = await startTwo();
    let isHolding = false;
    let release = () => {};
    await first.context.route('**/v1/tickets?*', async (route) => {
      if (isHolding) {
        isHolding = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      await route.fallback();
    });
    await first.pick(5, 'โซดา');
    isHolding = true;
    // หน้าสั่งถามทุก 30 วินาที
    await expect.poll(() => isHolding, { timeout: 40_000 }).toBe(false);
    await first.send(5);
    await second.card(5, 'มีลูกค้า').waitFor();
    await second.startPaying(5, '12.00');
    await second.payCash('12.00');
    await expect.poll(() => tickets.left('5')).toEqual([]);
    release();
    await first.card(5, 'ว่าง').waitFor();
    expect((await first.where()).tickets).toEqual([]);
  }, 90_000);

  it('บิลก่อนหน้าของโต๊ะยังไม่ถึงเซิร์ฟเวอร์ ต้องถามก่อนคิดเงินรอบใหม่', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await second.pick(5, 'ปลาเส้น');
    await first.startPaying(5, '12.00');
    let isBlocked = true;
    await first.context.route('**/v1/sync/push', (route) =>
      isBlocked ? route.abort('connectionreset') : route.fallback(),
    );
    await first.payCash('12.00');
    await first.button('กลับไปหน้าโต๊ะ').click();
    await second.send(5);
    await first.card(5, 'มีลูกค้า\\s*10.00').waitFor();
    await first.askToPay(5, '10.00');
    await first.button('ถามแล้ว คิดเงินต่อ').waitFor();
    isBlocked = false;
    await expect.poll(async () => (await first.pending()).length, { timeout: 30_000 }).toBe(0);
    await first.button('กลับไปที่โต๊ะ').click();
    await first.pauseTaps();
    await first.button('คิดเงิน 10.00').click();
    await first.button('รับเงิน 10.00').waitFor();
    await second.card(5, 'กำลังคิดเงิน').waitFor();
  }, 60_000);

  it('เลือกค้างไว้แล้วกลับหน้าโต๊ะ ขณะเครื่องอื่นเปิดโต๊ะเดียวกัน เห็นเป็นโต๊ะเดียว', async () => {
    const [first, second] = await startTwo();
    await first.pick(3, 'โซดา');
    await second.order(3, 'ปลาเส้น');
    await first.run('await sync.pollTicketsNow();');
    await first.button('หน้าโต๊ะ').click();
    await first.card(3).waitFor();
    expect(await first.card(3).count()).toBe(1);
    expect((await first.where()).tickets).toEqual([
      { table: '3', draft: ['โซดา 1'], items: ['ปลาเส้น 1'] },
    ]);
  });

  it('รอบที่เลือกค้างไว้ย้ายไปบิลใหม่ของโต๊ะ เมื่อบิลเดิมจ่ายที่เครื่องอื่นแล้ว', async () => {
    const [first, second] = await startTwo();
    await second.order(3, 'ปลาเส้น');
    await first.card(3, 'มีลูกค้า').waitFor();
    await first.pick(3, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await second.startPaying(3, '10.00');
    await second.payCash('10.00');
    const draft = ['โซดา 1'];
    const tables = async () => (await first.where()).tickets;
    await expect.poll(tables, { timeout: 10_000 }).toEqual([{ table: '3', draft, items: [] }]);
    await second.button('กลับไปหน้าโต๊ะ').click();
    await second.order(3, 'ปลาเส้น');
    await expect
      .poll(tables, { timeout: 10_000 })
      .toEqual([{ table: '3', draft, items: ['ปลาเส้น 1'] }]);
    await first.card(3).click();
    await first.button('สั่งต่อ').click();
    await first.pauseTaps();
    await first.send(3);
    await second.card(3, 'มีลูกค้า\\s*22.00').waitFor();
  });
});

describe('เซิร์ฟเวอร์ถูกกู้ย้อน', () => {
  it('โต๊ะที่มีลูกค้าไม่หายจากจอ และโต๊ะที่จ่ายแล้วไม่กลับมาให้เก็บเงินซ้ำ', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.order(3, 'ปลาเส้น');
    await second.startPaying(3, '10.00');
    await second.payCash('10.00');
    await second.button('กลับไปหน้าโต๊ะ').click();
    await first.card(3, 'ว่าง').waitFor();
    await first.move(5, 6);
    await second.card(6, 'มีลูกค้า\\s*12.00').waitFor();

    const restored = new FakeTickets();
    for (const { api } of [first, second]) {
      api.lose([...api.received.keys()]);
      api.tickets = restored;
      // ทีละงานและช้า จึงมีช่วงที่เซิร์ฟเวอร์ได้งานสั่งแล้วแต่ยังไม่ได้บิลหรือการย้าย
      api.refusePush = (operations) =>
        operations.length > 1 ? FakeApi.refuse(400, 'invalid_request', 'ชุดใหญ่ไป') : null;
      api.beforePushReply = async () => {
        await new Promise((resolve) => setTimeout(resolve, 700));
        return true;
      };
    }
    const shown = async (station: Station) => {
      await station.run('void sync.pollTicketsNow();');
      return (await station.where()).tickets.map(({ table }) => table);
    };
    const until = Date.now() + 8000;
    while (Date.now() < until) {
      expect(await shown(first)).toContain('6');
      expect(await shown(second)).not.toContain('3');
    }
    expect(restored.left('6')).toEqual(['โซดา 1']);
    expect(restored.left('3')).toEqual([]);
    expect(restored.moves).toEqual(['5 ไป 6']);
    await second.order(6, 'ปลาเส้น');
    await first.card(6, 'มีลูกค้า\\s*22.00').waitFor();
  }, 60_000);
});

describe('เครื่องที่เก็บเงินแล้วกลับมาหลังเลขโต๊ะของเซิร์ฟเวอร์ที่กู้ตามทัน', () => {
  /** เครื่อง 2 เก็บเงินโต๊ะ 3 แล้วขาดการติดต่อระหว่างที่กู้ คืนฟังก์ชันให้ติดต่อได้โดยไม่มีเหตุการณ์ online */
  async function payThenRestore(first: Station, second: Station) {
    await first.order(3, 'ปลาเส้น');
    await second.card(3, 'มีลูกค้า').waitFor();
    await second.startPaying(3, '10.00');
    await second.payCash('10.00');
    await second.button('กลับไปหน้าโต๊ะ').click();
    await second.card(3, 'ว่าง').waitFor();
    await expect.poll(async () => (await second.pending()).length).toBe(0);
    let isCut = true;
    await second.context.route('**/v1/**', (route) =>
      isCut ? route.abort('connectionreset') : route.fallback(),
    );
    const restored = new FakeTickets();
    for (const { api } of [first, second]) {
      api.lose([...api.received.keys()]);
      api.tickets = restored;
    }
    await first.run('await sync.syncNow();');
    const known = (await second.run<number>(`return database.readState('ticketRev');`)) ?? 0;
    // เครื่องแรกทำงานต่อจนเลขแซงเครื่องที่สอง
    while (restored.changes(0).rev <= known) await first.order(5, 'โซดา');
    await expect.poll(async () => (await first.pending()).length).toBe(0);
    expect(restored.left('3')).toEqual(['ปลาเส้น 1']);
    return {
      restored,
      reconnect: () => {
        isCut = false;
      },
    };
  }

  it('โต๊ะที่จ่ายแล้วไม่กลับมาบนจอเลย และเซิร์ฟเวอร์รู้ว่าจ่ายแล้ว', async () => {
    const [first, second] = await startTwo();
    const { restored, reconnect } = await payThenRestore(first, second);
    reconnect();
    const until = Date.now() + 20_000;
    let hasFresh = false;
    while (Date.now() < until && !hasFresh) {
      const shown = (await second.where()).tickets.map(({ table }) => table);
      expect(shown).not.toContain('3');
      hasFresh = shown.includes('5');
    }
    expect(hasFresh).toBe(true);
    expect(restored.left('3')).toEqual([]);
    expect(await second.orders()).toHaveLength(1);
    await first.card(3, 'ว่าง').waitFor();
  }, 90_000);

  it('กดคิดเงินโต๊ะอื่นเป็นคำขอแรก คำตอบของการจองไม่พาโต๊ะที่จ่ายแล้วกลับมา', async () => {
    const [first, second] = await startTwo();
    await first.order(6, 'โซดา');
    await second.card(6, 'มีลูกค้า').waitFor();
    const { reconnect } = await payThenRestore(first, second);
    // การถามเป็นรอบไปไม่ถึง เหลือแค่คำขอจอง
    let isPollCut = true;
    await second.context.route('**/v1/tickets?*', (route) =>
      isPollCut ? route.abort('connectionreset') : route.fallback(),
    );
    reconnect();
    const claimed = await second.run<{ name: string }>(`
      const ticket = (await database.tickets.toArray()).find(({ tableName }) => tableName === '6');
      const [person] = await sync.readStaff(database);
      return sync.withClaimLock(database, () => sync.claimTicket(database,
        { ticketId: ticket.id, tableId: ticket.tableId, staffId: person.id, takeOver: null }));`);
    expect(claimed).toEqual({ name: 'unanswered' });
    const tables = async () => (await second.where()).tickets.map(({ table }) => table);
    expect(await tables()).not.toContain('3');
    isPollCut = false;
    await expect.poll(tables, { timeout: 20_000 }).toContain('5');
    expect(await tables()).not.toContain('3');
  }, 90_000);
});

describe('เน็ตหลุด', () => {
  it('จองแล้วเน็ตหลุด รับเงินและปิดบิลได้เลย แล้วส่งเองเมื่อเน็ตกลับมา', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await first.startPaying(5, '12.00');
    await first.setOnline(false);
    const from = Date.now();
    await first.payCash('12.00');
    expect(Date.now() - from).toBeLessThan(5000);
    await second.card(5, 'กำลังคิดเงิน').waitFor();
    await first.setOnline(true);
    await second.card(5, 'ว่าง').waitFor();
    expect(tickets.left('5')).toEqual([]);
    // ห้ามเลิกจองก่อนบิลถึงเซิร์ฟเวอร์
    expect(tickets.claims).toEqual(['5 จุด 1']);
  });

  it('สั่งได้ บอกเวลาของข้อมูลและรอบที่รอส่ง เน็ตกลับมาแล้วถึงทุกเครื่องเอง', async () => {
    const [first, second] = await startTwo();
    await second.order(5, 'โซดา');
    await first.card(5, 'มีลูกค้า\\s*12.00').waitFor();
    await first.setOnline(false);
    await first.text(/ไม่มีเน็ต โต๊ะของเครื่องอื่นเป็นข้อมูลเมื่อ .*\d\d:\d\d/).waitFor();
    await first.order(5, 'ปลาเส้น');
    await first.order(1, 'โซดา');
    await first.card(5).click();
    await first
      .detail(5)
      .getByRole('region', { name: 'รอบที่ 2' })
      .getByText('รอส่ง', { exact: true })
      .waitFor();
    expect(tickets.left('5')).toEqual(['โซดา 1']);
    await first.setOnline(true);
    await second.card(5, 'มีลูกค้า\\s*22.00').waitFor();
    await second.card(1, 'มีลูกค้า\\s*12.00').waitFor();
    await first.text(/ไม่มีเน็ต โต๊ะของเครื่องอื่น/).waitFor({ state: 'hidden' });
    expect(await first.page.getByText('รอส่ง', { exact: true }).count()).toBe(0);
  });

  it('คิดเงินโดยไม่ได้จองต้องยืนยันคำเตือนก่อน', async () => {
    const [first] = await startTwo();
    await first.order(5, 'โซดา');
    await expect.poll(() => tickets.left('5')).toEqual(['โซดา 1']);
    await first.setOnline(false);
    const from = Date.now();
    await first.askToPay(5, '12.00');
    await first.page.getByRole('heading', { name: 'คิดเงินโดยไม่มีเน็ต' }).waitFor();
    expect(Date.now() - from).toBeLessThan(4500);
    await first.button('กลับไปที่โต๊ะ').click();
    await first.pauseTaps();
    await first.button('คิดเงิน 12.00').click();
    await first.pauseTaps();
    await first.button('ถามแล้ว คิดเงินต่อ').click();
    await first.button('รับเงิน 12.00').waitFor();
    await first.pauseTaps();
    await first.payCash('12.00');
    expect(await first.orders()).toHaveLength(1);
  });

  it('เน็ตหลุดขณะเครื่องอื่นคิดเงินอยู่ ยังสั่งได้แต่บอกให้ถามก่อน', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    await second.startPaying(5, '12.00');
    await first.card(5, 'กำลังคิดเงิน').click();
    await first.text('กำลังคิดเงินที่ จุด 2').waitFor();
    await first.setOnline(false);
    await first.text('ข้อมูลล่าสุดคือ จุด 2 กำลังคิดเงินโต๊ะนี้').waitFor();
    await first.pauseTaps();
    await first.button('สั่งเพิ่ม').click();
    await first.text('กำลังสั่ง').waitFor();
  });

  it('เซิร์ฟเวอร์ไม่ว่างถือเหมือนไม่มีเน็ต และตอบเกิน 3 วินาทีแล้วการจองที่ได้ช้าถูกเลิกเอง', async () => {
    const [first, second] = await startTwo();
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า').waitFor();
    const { promise: until, resolve: answer } = Promise.withResolvers<void>();
    first.api.slowReply = { to: 'POST /v1/tickets/', until };
    await first.askToPay(5, '12.00');
    await first.button('ถามแล้ว คิดเงินต่อ').waitFor();
    await first.button('กลับไปที่โต๊ะ').click();
    answer();
    first.api.slowReply = null;
    await expect.poll(() => tickets.claims, { timeout: 8000 }).toEqual(['5 จุด 1', '5 เลิก']);
    await second.startPaying(5, '12.00');
  });

  it('ร้านที่มีจุดเดียวไม่ต้องยืนยัน และไม่เห็นข้อความเรื่องเครื่องอื่น', async () => {
    const only = await Station.start(1, 'ฝน', { registerCount: 1 });
    await only.setOnline(false);
    await only.order(5, 'โซดา');
    await only.startPaying(5, '12.00');
    await only.payCash('12.00');
    await only.button('กลับไปหน้าโต๊ะ').click();
    await only.card(5, 'ว่าง').waitFor();
    expect(await only.page.getByText(/เครื่องอื่น|รอส่ง$/).count()).toBe(0);
  });
});
