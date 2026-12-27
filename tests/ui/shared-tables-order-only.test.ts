import { describe, expect, it } from 'vitest';
import {
  expectEverySize,
  Station,
  type StationOptions,
  startTwo,
  tickets,
} from './shared-tables-station.ts';

describe('เครื่องรับออเดอร์อย่างเดียว', () => {
  it('สั่งและยกเลิกได้โดยไม่เปิดกะ ไม่มีหน้ารับเงินกับกะ แล้วจุดรับเงินคิดเงินต่อ', async () => {
    const [first, phone] = await startTwo({ orderOnly: 2 });
    expect(await phone.tabs()).toEqual(['โต๊ะ', 'สินค้า']);
    expect(await phone.button('ขายหน้าร้าน').count()).toBe(0);
    await phone.order(5, 'โซดา', 'ปลาเส้น');
    await first.card(5, 'มีลูกค้า\\s*22.00').waitFor();
    await phone.card(5).click();
    const detail = phone.detail(5);
    await detail.getByText('เครื่องนี้รับออเดอร์อย่างเดียว คิดเงินที่ จุด 1').waitFor();
    expect(await detail.innerText()).toMatch(/ยอดตอนนี้\s*22\.00/);
    expect(await detail.getByRole('button', { name: /^คิดเงิน/ }).count()).toBe(0);

    await phone.button('ยกเลิก ปลาเส้น รอบที่ 1').click();
    await phone.page.getByRole('dialog').getByText('สั่งผิด').click();
    await phone.button('ยืนยันยกเลิกรายการ').click();
    await first.card(5, 'มีลูกค้า\\s*12.00').waitFor();
    await first.startPaying(5, '12.00');
    // จองที่จุดรับเงินแล้ว เครื่องนี้แย่งไปคิดเงินไม่ได้
    await phone.text('กำลังคิดเงินที่ จุด 1').waitFor();
    expect(await phone.button('คิดเงินที่เครื่องนี้แทน').count()).toBe(0);
    await first.payCash('12.00');
    await phone.card(5, 'ว่าง').waitFor();
    expect(await phone.orders()).toEqual([]);
  });

  it('จุดรับเงินที่ไม่มีเน็ตต้องยืนยันก่อน เพราะเครื่องรับออเดอร์อาจสั่งเพิ่มไปแล้ว', async () => {
    const [first, phone] = await startTwo({ orderOnly: 2 });
    await phone.setOnline(false);
    await phone.order(5, 'โซดา');
    await phone.setOnline(true);
    await first.card(5, 'มีลูกค้า\\s*12.00').waitFor({ timeout: 20_000 });
    await first.setOnline(false);
    await phone.order(5, 'ปลาเส้น');
    await expect.poll(() => tickets.left('5')).toEqual(['โซดา 1', 'ปลาเส้น 1']);
    await first.askToPay(5, '12.00');
    await first.button('ถามแล้ว คิดเงินต่อ').waitFor();
    expect(await first.button('รับเงิน 12.00').count()).toBe(0);
  });

  it('จุดที่เพิ่งเปลี่ยนยังรับเงินได้จนปิดกะ จุดรับเงินที่ไม่มีเน็ตจึงต้องยืนยันก่อน', async () => {
    const [first, second] = await startTwo();
    for (const station of [first, second]) await station.setTakesPayment(2, false);
    await first.order(5, 'โซดา');
    await second.card(5, 'มีลูกค้า\\s*12.00').waitFor();
    await first.setOnline(false);
    await second.startPaying(5, '12.00');
    await second.payCash('12.00');
    await first.askToPay(5, '12.00');
    await first.button('ถามแล้ว คิดเงินต่อ').waitFor();
  });

  it('เปลี่ยนขณะเปิดกะ ยังรับเงินได้จนปิดกะ แล้วสลับกลับได้โดยรอบที่เลือกค้างไม่หาย', async () => {
    const station = await Station.start(2, 'บอย', { hasRealShift: true });
    await station.order(5, 'โซดา');
    await station.setTakesPayment(2, false);
    expect(await station.tabs()).toContain('กะ');
    await station.startPaying(5, '12.00');
    await station.payCash('12.00');
    await station.button('กลับไปหน้าโต๊ะ').click();

    await station.goTo('กะ');
    await station.closeShift({ 'ธนบัตร 1,000': 1, 'เหรียญ 10': 1, 'เหรียญ 1': 2 });
    expect(await station.button('เปิดกะใหม่').count()).toBe(0);
    await station.button('ไปที่โต๊ะ').click();
    await station.board().waitFor();
    await expect.poll(station.tabs).toEqual(['โต๊ะ', 'สินค้า']);

    await station.pick(1, 'โซดา', 'ปลาเส้น');
    await station.setTakesPayment(2, true);
    await station.openShift();
    await station.text('กำลังสั่ง').waitFor();
    expect(await station.where()).toMatchObject({ cart: ['โซดา 1', 'ปลาเส้น 1'], at: '1 order' });
    await expect.poll(station.tabs).toEqual(['ขาย', 'บิล', 'สินค้า', 'กะ']);
    await station.pauseTaps();
    await station.send(1);
  });
});

describe('ปิดกะขณะมีโต๊ะเปิด', () => {
  const shiftHeading = (station: Station, name: string) =>
    station.page.getByRole('heading', { name, exact: true });

  it('จุดอื่นรับเงินได้ เห็นคำเตือนแล้วปิดได้ และจุดอื่นคิดเงินต่อ', async () => {
    const [first, second] = await startTwo({ hasRealShift: true });
    await first.order(5, 'โซดา', 'ปลาเส้น');
    await first.order(1, 'โซดา');
    await second.card(5, 'มีลูกค้า\\s*22.00').waitFor();
    await first.goTo('กะ');
    await shiftHeading(first, 'ยังมีโต๊ะเปิดอยู่ 2 โต๊ะ').waitFor();
    const text = await first.page.getByRole('main').innerText();
    expect(text).toMatch(/โต๊ะ 5\s+22\.00/);
    expect(text).toMatch(/โต๊ะ 1\s+12\.00/);
    expect(text).toContain('จุด 2 คิดเงินโต๊ะเหล่านี้ต่อ เงินจะเข้าลิ้นชักของ จุด 2');
    expect(text).not.toContain('ยังไม่ส่ง');
    await first.button('นับเงินต่อ').click();
    await first.pauseTaps();
    await first.closeShift({ 'ธนบัตร 1,000': 1 });
    await second.startPaying(5, '22.00');
    await second.payCash('22.00');
    await expect.poll(() => tickets.left('5')).toEqual([]);
    expect(tickets.left('1')).toEqual(['โซดา 1']);
  });

  it('รอบที่ยังไม่สั่งต้องจบก่อน และบอกเมื่อรายการยังไม่ส่ง', async () => {
    const first = await Station.start(1, 'ฝน');
    await first.setOnline(false);
    await first.order(1, 'โซดา');
    await first.pick(5, 'โซดา');
    await first.button('หน้าโต๊ะ').click();
    await first.card(5, 'ยังไม่สั่ง').waitFor();
    await first.goTo('กะ');
    await first.text('มีโต๊ะที่ยังไม่ได้กดสั่ง 1 โต๊ะ').waitFor();
    expect(await first.button('นับเงินต่อ').count()).toBe(0);
    await first.button('ไปหน้าขาย').click();
    await first.pick(5);
    await first.send(5);
    await first.goTo('กะ');
    await first.text(/มีรายการที่ยังไม่ส่ง/).waitFor();
    await first.button('กลับไปที่โต๊ะ').click();
    await first.board().waitFor();
  });

  it('จุดอื่นรับออเดอร์อย่างเดียว ยังปิดไม่ได้จนคิดเงินครบ', async () => {
    const first = await Station.start(1, 'ฝน', { orderOnly: 2 });
    await first.order(5, 'โซดา');
    await first.goTo('กะ');
    await first.text('มีโต๊ะที่ยังไม่คิดเงิน 1 โต๊ะ').waitFor();
    expect(await first.button('นับเงินต่อ').count()).toBe(0);
    const closing = `return sync.confirmCount(database, {
      id: crypto.randomUUID(), shiftId: (await sync.readShift(database)).id, countedSatang: 0,
    }).then(() => 'นับได้', ({ code }) => code);`;
    expect(await first.run(closing)).toBe('bills_left');
  });
});

describe('สั่งด้วยมือเดียวบนมือถือ', () => {
  const startPhone = async (options: StationOptions = {}) => {
    const phone = await Station.start(2, 'บอย', { orderOnly: 2, width: 390, ...options });
    const menu = phone.page.getByRole('region', { name: 'สินค้า' });
    const row = (name: string) => menu.getByRole('listitem').filter({ hasText: name });
    const pick = (name: string) => row(name).getByRole('button').first();
    const less = (name: string) => phone.button(`ลด ${name}`);
    const count = (name: string, quantity: number) =>
      pick(name).filter({ hasText: new RegExp(`ในรอบนี้ ${quantity}$`) });
    const start = async (n: number) => {
      await phone.card(n).click();
      await menu.waitFor();
      await phone.pauseTaps();
    };
    return { phone, page: phone.page, menu, row, pick, less, count, start };
  };
  const round = /^ดูรอบนี้/;
  const send = /^สั่งเข้าโต๊ะ 5/;

  it('ปุ่มที่ใช้ทุกรอบอยู่ครึ่งล่าง เห็นอย่างน้อย 7 เมนู และหัวร้านถูกซ่อน', async () => {
    const { phone, page, menu, start, pick } = await startPhone();
    await start(5);
    expect(await phone.button('เปลี่ยนคนขาย').count()).toBe(0);
    await phone.button('ส่งครบแล้ว').waitFor();
    const expectLow = async (...names: (string | RegExp)[]) => {
      const { height } = page.viewportSize() ?? { height: 0 };
      for (const name of names) {
        const box = await phone.button(name).boundingBox();
        if (!box) throw new Error(`ไม่เห็นปุ่ม ${name}`);
        expect(box.y + box.height / 2, String(name)).toBeGreaterThan(height / 2);
        expect(box.y + box.height, String(name)).toBeLessThanOrEqual(height);
        expect(Math.min(box.width, box.height), String(name)).toBeGreaterThanOrEqual(48);
      }
    };
    for (const size of [
      { width: 360, height: 640 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      await expectLow('ทั้งหมด', 'ค้นหาสินค้า', 'หน้าโต๊ะ', round);
    }
    await page.setViewportSize({ width: 390, height: 760 });
    const list = await menu.locator('[class*="menuScroll"]').boundingBox();
    const rows = await menu.getByRole('listitem').all();
    const boxes = await Promise.all(rows.map((item) => item.boundingBox()));
    const bottom = (list?.y ?? 0) + (list?.height ?? 0);
    expect(
      boxes.filter((box) => box && box.y + box.height <= bottom).length,
    ).toBeGreaterThanOrEqual(7);

    await pick('โซดา').click();
    await phone.button(round).click();
    for (const size of [
      { width: 390, height: 844 },
      { width: 360, height: 640 },
    ]) {
      await page.setViewportSize(size);
      await expectLow('เพิ่มเมนู', send);
    }
    await phone.pauseTaps();
    await phone.send(5);
    await phone.card(5).click();
    await expectLow('ทุกโต๊ะ', 'สั่งเพิ่ม');
    const cancel = await phone.button('ยกเลิกทั้งโต๊ะ').boundingBox();
    expect(cancel?.y).toBeLessThan(320);
  });

  it('สามเมนูจบใน 6 แตะ แล้วจุดรับเงินเห็น', async () => {
    const { phone, pick } = await startPhone();
    await phone.card(5).click();
    await phone.pauseTaps();
    for (const name of ['โซดา', 'ปลาเส้น', 'ชาเขียวขวด']) await pick(name).click();
    await phone.button(round).click();
    await phone.pauseTaps();
    await phone.button(send).click();
    await phone.card(5, 'มีลูกค้า').waitFor();
    await expect.poll(() => tickets.left('5').length).toBe(3);
  });

  it('ลดจากแถวเมนู ลดจนหมดแล้วย้อนกลับได้', async () => {
    const { phone, start, pick, less, count } = await startPhone();
    await start(5);
    await pick('โซดา').click({ clickCount: 3 });
    await count('โซดา', 3).waitFor();
    await phone.pauseTaps();
    await less('โซดา').click();
    await count('โซดา', 2).waitFor();
    await less('โซดา').dblclick();
    await phone.button(/^ดูรอบนี้ 0/).waitFor();
    await phone.button('ย้อนกลับ').click();
    await count('โซดา', 1).waitFor();
  });

  it('แตะรัวทุกจุดของแถวนับเป็นเพิ่มทุกครั้ง ลดจนหมดแล้วแตะต่อไม่ใส่กลับ และแถวไม่ขยับ', async () => {
    const { phone, page, start, row, pick, less, count } = await startPhone({ width: 360 });
    await start(5);
    const before = await row('โซดา').boundingBox();
    if (!before) throw new Error('ไม่เห็นเมนู');
    // ตรงที่ปุ่ม − จะโผล่ แล้วกลางแถว แล้วตรงจำนวน
    let total = 0;
    for (const x of [before.width - 64, before.width / 2, before.width - 20]) {
      for (let tap = 0; tap < 5; tap += 1) {
        await page.mouse.click(before.x + x, before.y + before.height / 2);
      }
      total += 5;
      await count('โซดา', total).waitFor();
    }
    expect(await row('โซดา').boundingBox()).toEqual(before);
    await phone.pauseTaps();
    const minus = await less('โซดา').boundingBox();
    if (!minus) throw new Error('ไม่เห็นปุ่มลด');
    for (let tap = 0; tap < total + 4; tap += 1) {
      await page.mouse.click(minus.x + 24, minus.y + 24);
    }
    await phone.button(/^ดูรอบนี้ 0/).waitFor();
    await phone.pauseTaps();
    await pick('โซดา').click();
    await count('โซดา', 1).waitFor();
  });

  it('แตะปุ่มหลักรัว ๆ ได้ผลครั้งเดียว', async () => {
    const { phone, start, pick } = await startPhone();
    await start(5);
    await pick('โซดา').click();
    await phone.button(round).click({ clickCount: 4 });
    await phone.text('ทวนก่อนสั่ง').waitFor();
    await phone.pauseTaps();
    await phone.button(send).click({ clickCount: 4 });
    await phone.card(5, 'มีลูกค้า').waitFor();
    await expect.poll(() => tickets.left('5')).toEqual(['โซดา 1']);
  });

  it('เมนูที่สั่งหลายแบบพาไปเลือกแถวเอง', async () => {
    const { phone, page, start, row, count } = await startPhone({ scenario: 'cafe' });
    await start(5);
    const item = page.getByRole('listitem').filter({ hasText: /เลือก/ }).first();
    const name = (await item.locator('[class*="menuName"]').innerText()).trim();
    const add = async (change: boolean) => {
      await row(name).first().getByRole('button').first().click();
      const dialog = phone.dialog(name);
      await dialog.waitFor();
      if (change) await dialog.locator('fieldset button[aria-pressed="false"]').first().click();
      await dialog.getByRole('button', { name: /^ใส่บิล/ }).click();
      await dialog.waitFor({ state: 'hidden' });
      await phone.pauseTaps();
    };
    await add(false);
    await phone.button(`ลด ${name}`).waitFor();
    await add(true);
    await count(name, 2).waitFor();
    await row(name).getByText('หลายแบบ').waitFor();
    await phone.button(`เลือก ${name} ที่จะลด`).click({ clickCount: 3 });
    await phone.text('ทวนก่อนสั่ง').waitFor();
    const lines = page.getByRole('region', { name: 'บิล' }).getByRole('listitem');
    expect(await lines.count()).toBe(2);
  });

  it('ค้นหาเหนือแป้นพิมพ์ แล้วปิดกลับไปหมวดเดิม', async () => {
    const { phone, page, menu, start, pick } = await startPhone();
    await start(5);
    await phone.button('ขนม').click();
    const names = await menu.getByRole('listitem').allInnerTexts();
    await phone.button('ค้นหาสินค้า').click();
    const field = page.getByRole('textbox', { name: 'ค้นหาสินค้า' });
    await expect.poll(() => field.evaluate((node) => node === document.activeElement)).toBe(true);
    // Chromium ที่ใช้ทดสอบไม่มีแป้นพิมพ์ จึงบอกขนาดส่วนที่เห็นแทน
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      if (!viewport) throw new Error('ไม่มี visualViewport');
      Object.defineProperty(viewport, 'height', { configurable: true, value: 440 });
      viewport.dispatchEvent(new Event('resize'));
    });
    await field.fill('โซดา');
    await expect.poll(() => menu.getByRole('listitem').count()).toBe(1);
    for (const target of [field, phone.button(round), pick('โซดา')]) {
      const box = await target.boundingBox();
      expect((box?.y ?? 999) + (box?.height ?? 0)).toBeLessThanOrEqual(440);
    }
    await pick('โซดา').click();
    await phone.button('ปิดค้นหา').click();
    const opener = phone.button('ค้นหาสินค้า');
    await expect.poll(() => opener.evaluate((node) => node === document.activeElement)).toBe(true);
    await expect.poll(() => menu.getByRole('listitem').allInnerTexts()).toEqual(names);
    expect(await phone.button('ขนม').getAttribute('aria-pressed')).toBe('true');
    await phone.button(/^ดูรอบนี้ 1/).waitFor();
  });

  it('ไม่มีเน็ตยังสั่งได้ แถบบนบอกว่ารอส่ง และรอบที่ไม่สั่งอยู่กับโต๊ะ', async () => {
    const { phone, start, pick, count } = await startPhone();
    await phone.setOnline(false);
    await start(5);
    await pick('โซดา').click();
    await phone.button('หน้าโต๊ะ').click();
    await phone.card(5, 'ยังไม่สั่ง').click();
    await phone.pauseTaps();
    await phone.button('สั่งต่อ').click();
    await count('โซดา', 1).waitFor();
    await phone.pauseTaps();
    await phone.button(round).click();
    await phone.pauseTaps();
    await phone.button(send).click();
    await phone.card(5).click();
    await phone.button(/ออฟไลน์ รอส่ง 1 รายการ/).waitFor();
  });

  it('คำเตือนเน็ต ค่าสมาชิก และเก็บลงเครื่องไม่ได้ ยังเห็นโดยปุ่มหลักไม่หลุดจอ', async () => {
    const { phone, page, start, pick } = await startPhone({ width: 360 });
    const { shopData } = phone.api;
    if (!shopData) throw new Error('ยังไม่มีข้อมูลร้าน');
    // หมดอายุแล้ว 2 วัน ยังขายต่อได้ คนขายจึงเห็นด้วย
    const paidUntil = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const entitlement = { plan: 'month' as const, paidUntil, graceDays: 7 };
    phone.api.membership.entitlement = entitlement;
    phone.api.shopData = { ...shopData, context: { ...shopData.context, entitlement } };
    await phone.run('await sync.syncNow();');
    await page.setViewportSize({ width: 360, height: 640 });
    const expectOnScreen = async (text: string) => {
      for (const target of [phone.text(text), phone.button(round)]) {
        await target.waitFor();
        const box = await target.boundingBox();
        expect(box?.y, text).toBeGreaterThanOrEqual(0);
        expect((box?.y ?? 999) + (box?.height ?? 0), text).toBeLessThanOrEqual(640);
      }
    };
    await start(5);
    await expectOnScreen('ค่าสมาชิกหมดอายุแล้ว');
    await phone.setOnline(false);
    await phone.run(`const record = await database.readState('sync');
      await database.writeState('sync', { ...record, offlineMs: ${11 * 86_400_000} });`);
    await expectOnScreen('ไม่ได้ต่อเน็ตมา 11 วัน');
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('เต็ม', 'QuotaExceededError');
      };
    });
    await pick('โซดา').click();
    await expectOnScreen('ถ้าปิดแอปตอนนี้รายการจะหาย');
    await page.screenshot({ path: 'test-results/ui/shared-tables-one-hand-warnings.png' });
  });

  it('กด Tab แล้วโฟกัสไล่จากบนลงล่างตามที่เห็น', async () => {
    const { phone, page, start, pick } = await startPhone();
    const expectInOrder = async () => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const count = await page.getByRole('button').filter({ visible: true }).count();
      const seen: { x: number; y: number }[] = [];
      for (let step = 0; step < count; step += 1) {
        await page.keyboard.press('Tab');
        const place = await page.evaluate(() => {
          const node = document.activeElement;
          if (!node || node === document.body) return null;
          // รายการเมนูและแถบหมวดเลื่อนตามโฟกัส จึงใช้ตำแหน่งของกรอบแทน
          const list = node.closest('[class*="menuScroll"], [class*="categories"]');
          const box = (list ?? node).getBoundingClientRect();
          return { x: list ? 0 : box.x, y: box.y + box.height / 2 };
        });
        if (!place) break;
        seen.push(place);
      }
      expect(seen.length).toBeGreaterThan(3);
      const sorted = [...seen].sort((a, b) => (Math.abs(a.y - b.y) > 24 ? a.y - b.y : a.x - b.x));
      expect(seen).toEqual(sorted);
    };
    await start(5);
    await pick('โซดา').click();
    await expectInOrder();
    await phone.button(round).click();
    await phone.text('ทวนก่อนสั่ง').waitFor();
    await expectInOrder();
  });

  it('เครื่องที่รับเงินได้ใช้หน้าสั่งเดียวกัน ส่วนขายหน้าร้านและจอ 600 px เหมือนเดิม', async () => {
    const { phone, page, start, menu } = await startPhone({ orderOnly: 0 });
    await start(5);
    await phone.button(round).waitFor();
    await page.setViewportSize({ width: 600, height: 800 });
    await phone.button(/^ดูบิล 0 รายการ/).waitFor();
    expect(await menu.getByRole('listitem').count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 800 });
    await phone.button('หน้าโต๊ะ').click();
    await phone.pauseTaps();
    await phone.button('ขายหน้าร้าน').click();
    await phone.button(/^ดูบิล 0 รายการ/).waitFor();
    await phone.button('เปลี่ยนคนขาย').waitFor();
  });

  it('ไม่ล้นจอและเข้าถึงได้ ทั้งตัวหนังสือปกติและใหญ่', async () => {
    const { phone, start, pick } = await startPhone({ tableCount: 12 });
    const everySize = (name: string) => expectEverySize(phone, name, [360, 599]);
    await start(5);
    await pick('โซดา').click();
    await everySize('one-hand-menu');
    await phone.button('ค้นหาสินค้า').click();
    await everySize('one-hand-search');
    await phone.button(round).click();
    await everySize('one-hand-round');
    await phone.pauseTaps();
    await phone.button(send).click();
    await phone.card(5, 'มีลูกค้า').waitFor();
    await everySize('one-hand-tables');
    await phone.card(5).click();
    await everySize('one-hand-ticket');
  }, 60_000);
});

it('หน้าของเครื่องรับออเดอร์และปิดกะไม่ล้นจอและเข้าถึงได้', async () => {
  const [first, phone] = await startTwo({ orderOnly: 2 });
  await phone.order(5, 'โซดา', 'ปลาเส้น');
  await phone.order(1, 'โซดา');
  await expectEverySize(phone, 'order-only');
  await phone.card(5).click();
  await expectEverySize(phone, 'order-only-ticket');
  await first.setTakesPayment(2, true);
  await first.card(5, 'มีลูกค้า').waitFor();
  await first.goTo('กะ');
  await first.button('นับเงินต่อ').waitFor();
  await expectEverySize(first, 'close-shift');
}, 60_000);
