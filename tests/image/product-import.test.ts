import { randomUUID } from 'node:crypto';
import { type Catalog, catalogSchema, MAX_PRODUCTS } from '@pos/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { type Client, createHelpers, startApp } from './account-client.ts';
import { queryAs } from './database.ts';

const server = startApp();
const { openShop, enroll } = createHelpers(server);
afterAll(server.close);

type Shop = Awaited<ReturnType<typeof openShop>>;
let shop: Shop;
let owner: Client;
beforeEach(async () => {
  shop = await openShop();
  owner = shop.owner;
});

const admin = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', 'pos', sql, values);
const catalog = async (client = owner): Promise<Catalog> =>
  catalogSchema.parse((await client.get('/v1/catalog')).body);
const product = (name: string, values: object = {}) => ({
  id: randomUUID(),
  name,
  priceSatang: 1999,
  ...values,
});
const batch = (products: object[], categories: object[] = []) => ({
  id: randomUUID(),
  categories,
  products,
});
const send = (body: object, client = owner) => client.post('/v1/product-imports', body);
const movements = () =>
  admin<{ product_id: string; delta: number; cost: number | null }>(
    `SELECT product_id, delta_milli::float8 AS delta, unit_cost_satang::float8 AS cost, reason,
            staff_id, source_id
     FROM pos.stock_movements WHERE shop_id = $1 ORDER BY source_line`,
    [shop.shopId],
  );
const imports = () =>
  admin('SELECT * FROM pos.audit_logs WHERE shop_id = $1 AND action = $2', [
    shop.shopId,
    'product.import',
  ]);

describe('นำเข้าสินค้า', () => {
  it('เก็บทุกช่อง สร้างหมวดต่อท้าย ลงยอดตั้งต้น และบันทึกประวัติรายการเดียว', async () => {
    await owner.post('/v1/categories', { id: randomUUID(), name: 'เดิม' });
    const categories = [
      { id: randomUUID(), name: 'เครื่องปรุง' },
      { id: randomUUID(), name: 'ขนม' },
    ];
    const full = product('น้ำปลา', {
      categoryId: categories[0]?.id,
      sku: 'A-1',
      costSatang: 1500,
      unitName: 'ขวด',
      taxCategory: 'exempt',
      trackStock: true,
      barcodes: ['8850000000017', '8850000000024'],
      openingMilli: 24_000,
    });
    const weighed = product('ข้าวสาร', {
      sellBy: 'weight',
      unitName: 'กก.',
      trackStock: true,
      openingMilli: 35_500,
    });
    const empty = product('แชมพู', { trackStock: true, openingMilli: 0 });
    const plain = product('ไข่');
    const body = batch([full, weighed, empty, plain], categories);
    const reply = await send(body);
    expect(reply).toMatchObject({ status: 201, body: { productCount: 4 } });

    const saved = await catalog();
    expect(saved.categories.map(({ name }) => name)).toEqual(['เดิม', 'เครื่องปรุง', 'ขนม']);
    const find = (id: string) => saved.products.find((item) => item.id === id);
    const { openingMilli: _, ...fields } = full as typeof full & { openingMilli: number };
    expect(find(full.id)).toMatchObject({ ...fields, onHandMilli: 24_000, isAvailable: true });
    expect(find(weighed.id)).toMatchObject({ onHandMilli: 35_500, costSatang: null });
    expect(find(empty.id)).toMatchObject({ onHandMilli: 0, trackStock: true });
    expect(find(plain.id)).toMatchObject({ trackStock: false, categoryId: null, sku: null });

    const opening = { reason: 'opening', staff_id: shop.ownerId, source_id: body.id };
    expect(await movements()).toEqual([
      { ...opening, product_id: full.id, delta: 24_000, cost: 1500 },
      { ...opening, product_id: weighed.id, delta: 35_500, cost: null },
    ]);
    expect(await imports()).toMatchObject([
      {
        actor_staff_id: shop.ownerId,
        entity_id: body.id,
        after: {
          product_count: 4,
          category_names: ['เครื่องปรุง', 'ขนม'],
          opening_count: 2,
        },
      },
    ]);
  });

  it('ส่งชุดเดิมซ้ำพร้อมกันได้ผลเดิม และสินค้าไม่ซ้ำ', async () => {
    const body = batch(
      [product('ก', { trackStock: true, openingMilli: 5000 }), product('ข')],
      [{ id: randomUUID(), name: 'หมวด' }],
    );
    const replies = await Promise.all(Array.from({ length: 5 }, () => send(body, owner.copy())));
    expect(replies.map(({ status, body }) => [status, body.productCount])).toEqual(
      Array(5).fill([201, 2]),
    );
    const { products, categories } = await catalog();
    expect([products.length, categories.length]).toEqual([2, 1]);
    expect(await movements()).toHaveLength(1);
    expect(await imports()).toHaveLength(1);
  });

  it('คนละชุดที่มีสินค้าเดียวกันส่งพร้อมกัน เข้าได้ชุดเดียว', async () => {
    const same = () => batch([product('ชาไทย'), product(randomUUID())]);
    const replies = await Promise.all(
      [same(), same(), same()].map((body) => send(body, owner.copy())),
    );
    expect(replies.map(({ status }) => status).sort()).toEqual([201, 409, 409]);
    expect((await catalog()).products).toHaveLength(2);
  });

  it('ชนกับของที่มีอยู่แม้ตัวเดียว ไม่บันทึกอะไรเลย และของเดิมไม่เปลี่ยน', async () => {
    const existing = product('น้ำปลา', { sku: 'A-1', barcodes: ['012345678905'] });
    await owner.post('/v1/products', existing);
    await owner.post('/v1/categories', { id: randomUUID(), name: 'ขนม' });
    const before = await catalog();
    const added = { id: randomUUID(), name: 'ใหม่' };
    const refused = [
      batch([product('ใหม่'), product('อื่น', { barcodes: ['0012345678905'] })], [added]),
      batch([product('ใหม่'), product('อื่น', { sku: 'A-1' })], [added]),
      batch([product('ใหม่'), product(' น้ำปลา ')], [added]),
      batch([product('ใหม่')], [{ id: randomUUID(), name: 'ขนม' }]),
      batch([product('ใหม่')], [{ id: before.categories[0]?.id, name: 'อื่น' }]),
      batch([product('ใหม่', { categoryId: randomUUID() })], [added]),
      batch([{ ...product('ใหม่'), id: existing.id }], [added]),
    ];
    for (const body of refused) {
      expect(await send(body)).toMatchObject({ status: 409, body: { code: 'import_conflict' } });
    }
    expect(await catalog()).toEqual(before);
    expect(await imports()).toEqual([]);
  });

  const option = (name: string, priceSatang: number, isDefault = false) => ({
    id: randomUUID(),
    name,
    priceSatang,
    isDefault,
    isAvailable: true,
  });
  const starterBatch = () => {
    const size = {
      id: randomUUID(),
      name: 'ขนาด',
      minSelect: 1,
      maxSelect: 1,
      modifiers: [option('ปกติ', 0, true), option('ใหญ่', 1000)],
    };
    const extra = {
      id: randomUUID(),
      name: 'เพิ่มเติม',
      minSelect: 0,
      maxSelect: 1,
      modifiers: [option('เพิ่มช็อต', 1500)],
    };
    const drinks = { id: randomUUID(), name: 'กาแฟ' };
    return {
      ...batch(
        [
          product('ลาเต้', { categoryId: drinks.id, modifierGroupIds: [size.id, extra.id] }),
          product('เอสเพรสโซ', { categoryId: drinks.id, modifierGroupIds: [extra.id] }),
          product('บราวนี่'),
        ],
        [drinks],
      ),
      source: 'starter_menu',
      modifierGroups: [size, extra],
    };
  };
  const without = (rev: { rev: number }) => ({ ...rev, rev: undefined });

  it('เมนูตัวอย่างเข้าพร้อมตัวเลือกตามลำดับ และประวัติบอกว่ามาจากไหน', async () => {
    const mine = {
      id: randomUUID(),
      name: 'ขนาด',
      minSelect: 0,
      maxSelect: 1,
      modifiers: [option('แก้วใหญ่', 2000)],
    };
    await owner.post('/v1/modifier-groups', mine);
    const body = starterBatch();
    expect(await send(body)).toMatchObject({ status: 201, body: { productCount: 3 } });

    const saved = await catalog();
    // กลุ่มเดิมของร้านชื่อเดียวกันไม่ถูกแตะ
    expect(saved.modifierGroups.map(without)).toEqual(
      [mine, ...body.modifierGroups].map((group) => ({ ...group, rev: undefined })),
    );
    const groupsOf = (name: string) =>
      saved.products.find((item) => item.name === name)?.modifierGroupIds;
    const [size, extra] = body.modifierGroups.map(({ id }) => id);
    expect(groupsOf('ลาเต้')).toEqual([size, extra]);
    expect(groupsOf('เอสเพรสโซ')).toEqual([extra]);
    expect(groupsOf('บราวนี่')).toEqual([]);
    expect(await imports()).toMatchObject([
      {
        after: {
          source: 'starter_menu',
          product_count: 3,
          category_names: ['กาแฟ'],
          modifier_group_names: ['ขนาด', 'เพิ่มเติม'],
        },
      },
    ]);

    const { device } = await enroll(owner, shop.registerId);
    const pulled = (await device.get('/v1/sync/pull?from=0')).body;
    expect(pulled.modifiers).toHaveLength(4);
    expect(pulled.productModifierGroups).toHaveLength(3);
  });

  it('ส่งเมนูตัวอย่างชุดเดิมพร้อมกันหลายครั้ง ได้ชุดเดียว', async () => {
    const body = starterBatch();
    const replies = await Promise.all([1, 2, 3, 4].map(() => send(body, owner.copy())));
    expect(replies.map(({ status }) => status)).toEqual([201, 201, 201, 201]);
    const saved = await catalog();
    expect([saved.products.length, saved.modifierGroups.length, saved.categories.length]).toEqual([
      3, 2, 1,
    ]);
    expect(await imports()).toHaveLength(1);
  });

  it('กลุ่มตัวเลือกที่ใช้ไม่ได้ทำให้ไม่บันทึกอะไรเลย', async () => {
    const other = await openShop();
    const theirs = starterBatch();
    await send(theirs, other.owner);
    const empty = await catalog();
    const [group] = theirs.modifierGroups;
    for (const modifierGroupIds of [[randomUUID()], [group?.id]]) {
      const reply = await send(batch([product('ก'), product('ข', { modifierGroupIds })]));
      expect(reply).toMatchObject({ status: 409, body: { code: 'import_conflict' } });
    }
    const first = starterBatch();
    await send(first);
    // กลุ่มที่มีอยู่แล้วส่งมาเป็นกลุ่มใหม่ไม่ได้ และตัวเลือกย้ายกลุ่มไม่ได้
    const again = starterBatch();
    const reused = { ...again, modifierGroups: [...again.modifierGroups, first.modifierGroups[0]] };
    reused.products = [product('ใหม่')];
    expect((await send(reused)).body.code).toBe('import_conflict');
    const moved = { ...starterBatch(), products: [product('ใหม่')], categories: [] };
    const [target] = moved.modifierGroups;
    if (target) target.modifiers = first.modifierGroups[0]?.modifiers ?? [];
    expect((await send(moved)).status).toBe(400);
    const now = await catalog();
    expect([now.products.length, now.modifierGroups.length]).toEqual([3, 2]);
    expect(empty.products).toEqual([]);
  });

  it('ค่าที่ผิดแม้ตัวเดียว ไม่บันทึกอะไรเลย', async () => {
    for (const wrong of [
      { priceSatang: -1 },
      { priceSatang: 1.5 },
      { openingMilli: 1000 },
      { trackStock: true, openingMilli: 1500 },
      { trackStock: true, openingMilli: -1000 },
      { shopId: shop.shopId },
    ]) {
      expect((await send(batch([product('ก'), product('ข', wrong)]))).status).toBe(400);
    }
    expect((await catalog()).products).toEqual([]);
  });

  it('รหัสหมวดหรือสินค้าของร้านอื่นใช้ไม่ได้ และไม่กระทบร้านนั้น', async () => {
    const other = await openShop();
    const theirs = { id: randomUUID(), name: 'หมวดลับ' };
    await other.owner.post('/v1/categories', theirs);
    const secret = product('สินค้าลับ', { categoryId: theirs.id });
    await other.owner.post('/v1/products', secret);
    const before = await catalog(other.owner);

    const withTheirs = await send(batch([product('ก', { categoryId: theirs.id })]));
    expect(withTheirs.body.code).toBe('import_conflict');
    // รหัสสินค้าแยกกันคนละร้าน รหัสเดียวกันจึงเป็นคนละตัว
    expect((await send(batch([{ ...product('ของเรา'), id: secret.id }]))).status).toBe(201);
    expect(await catalog(other.owner)).toEqual(before);
  });

  it('คนขายและเครื่องที่ไม่มีสิทธิ์เจ้าของนำเข้าไม่ได้', async () => {
    const { device } = await enroll(owner, shop.registerId);
    const reply = await send(batch([product('ก')]), device);
    expect(reply).toMatchObject({ status: 401, body: { code: 'owner_required' } });
    expect((await catalog()).products).toEqual([]);
  });

  it('5,000 ตัวที่กรอกทุกช่องเสร็จใน 10 วินาที เปิดดูได้ทันที แล้วเพิ่มอีกไม่ได้', async () => {
    const products = Array.from({ length: MAX_PRODUCTS }, (_, n) =>
      product(`สินค้าทดสอบที่ชื่อยาวพอสมควร ขนาดบรรจุ 500 กรัม ${n}`, {
        sku: `SKU-${n}`,
        costSatang: n,
        trackStock: true,
        // เต็มเพดานจำนวนบาร์โค้ดต่อครั้ง
        barcodes: [String(8_850_000_000_000 + n), String(8_860_000_000_000 + n)],
        openingMilli: 1000 * (n + 1),
      }),
    );
    const started = performance.now();
    const reply = await send(batch(products));
    const seconds = (performance.now() - started) / 1000;
    expect(reply.body).toEqual({ productCount: MAX_PRODUCTS });
    console.log(`นำเข้า ${MAX_PRODUCTS} ตัวใน ${seconds.toFixed(1)} วินาที`);
    expect(seconds).toBeLessThan(10);
    // ก่อนที่ฐานข้อมูลจะเก็บสถิติของแถวใหม่ รายการต้องไม่ช้าจนเปิดไม่ได้
    const opened = performance.now();
    expect((await catalog()).products).toHaveLength(MAX_PRODUCTS);
    expect(performance.now() - opened).toBeLessThan(3000);
    const { device } = await enroll(owner, shop.registerId);
    const pulled = await device.get('/v1/sync/pull?from=0');
    expect(pulled.status, 'เครื่องขายดึงสินค้าได้ทันที').toBe(200);
    const [balance] = await admin<{ same: boolean }>(
      `SELECT count(*) = $2 AND bool_and(b.on_hand_milli = m.total) AS same
       FROM pos.stock_balances b
       JOIN (SELECT product_id, sum(delta_milli) AS total FROM pos.stock_movements
             WHERE shop_id = $1 GROUP BY product_id) m USING (product_id)
       WHERE b.shop_id = $1`,
      [shop.shopId, MAX_PRODUCTS],
    );
    expect(balance?.same).toBe(true);
    const full = await send(batch([product('อีกตัว')]));
    expect(full).toMatchObject({ status: 409, body: { code: 'catalog_full' } });
  });
});
