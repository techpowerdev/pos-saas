import { randomUUID } from 'node:crypto';
import {
  type Catalog,
  type CatalogModifierGroup,
  type CatalogProduct,
  catalogSchema,
  modifierGroupSchema,
  type PullResponse,
  productSchema,
} from '@pos/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createHelpers, newPhone, newShop, ownerPin, startApp } from './account-client.ts';
import { queryAs } from './database.ts';

const server = startApp();
const { signIn, openShop, enroll } = createHelpers(server);
afterAll(server.close);

type Shop = Awaited<ReturnType<typeof openShop>>;
let shop: Shop;
let owner: Client;
beforeAll(async () => {
  shop = await openShop();
  owner = shop.owner;
});

const admin = <Row extends object>(sql: string, values: unknown[] = []) =>
  queryAs<Row & Record<string, unknown>>('pos', 'pos', sql, values);
const catalog = async (client = owner): Promise<Catalog> =>
  catalogSchema.parse((await client.get('/v1/catalog')).body);

async function addProduct(values: object = {}, client = owner): Promise<CatalogProduct> {
  const body = { id: randomUUID(), name: 'ลาเต้เย็น', priceSatang: 6500, ...values };
  const reply = await client.post('/v1/products', body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return productSchema.parse(reply.body);
}
async function addCategory(name: string, client = owner) {
  const { status, body } = await client.post('/v1/categories', { id: randomUUID(), name });
  expect(status).toBe(201);
  return body as { id: string; rev: number; name: string };
}
const edit = ({ id, rev }: { id: string; rev: number }, change: object, client = owner) =>
  client.patch(`/v1/products/${id}`, { rev, ...change });
const history = (entityId: string) =>
  admin<{ action: string; before: object | null; after: object | null }>(
    `SELECT action, before, after, actor_staff_id FROM pos.audit_logs
     WHERE entity_id = $1 ORDER BY received_at, id`,
    [entityId],
  );

describe('เพิ่มสินค้า', () => {
  it('ใส่ชื่อและราคาอย่างเดียวได้ และส่งซ้ำพร้อมกันได้สินค้าตัวเดียว', async () => {
    const body = { id: randomUUID(), name: 'อเมริกาโน่', priceSatang: 5500 };
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => owner.copy().post('/v1/products', body)),
    );
    expect(replies.map(({ status }) => status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(replies.map((reply) => reply.body.rev)).size).toBe(1);
    const saved = (await catalog()).products.filter(({ name }) => name === body.name);
    expect(saved).toMatchObject([
      { ...body, costSatang: null, categoryId: null, unitName: 'ชิ้น', taxCategory: 'vat' },
    ]);
    expect(await history(body.id)).toHaveLength(1);
  });

  it('เก็บทุกช่องตรงกับที่ส่ง และบันทึกประวัติ', async () => {
    const category = await addCategory('กาแฟ');
    const values = {
      name: 'เมล็ดกาแฟ',
      priceSatang: 1999,
      costSatang: 1,
      categoryId: category.id,
      sku: 'CF-02',
      sellBy: 'weight',
      unitName: 'กก.',
      taxCategory: 'exempt',
      trackStock: true,
      isAvailable: false,
      barcodes: ['8850000000099', 'AB-12'],
    };
    const product = await addProduct(values);
    expect(product).toMatchObject(values);
    expect((await owner.get(`/v1/products/${product.id}`)).body).toEqual(product);
    const [created] = await history(product.id);
    expect(created).toMatchObject({
      action: 'product.create',
      actor_staff_id: shop.ownerId,
      after: { name: 'เมล็ดกาแฟ', price_satang: 1999, cost_satang: 1, barcodes: values.barcodes },
    });
  });

  it('บอกว่าร้านจด VAT หรือไม่', async () => {
    expect((await catalog()).vatRegistered).toBe(false);
    const client = new Client(server.app);
    await signIn(client, newPhone());
    const vat = {
      registered: true,
      legalName: 'บริษัท สมมติ จำกัด',
      taxId: '1234567890121',
      address: 'ที่อยู่สมมติ',
    };
    await client.post('/v1/shops', { ...newShop, vat });
    expect(await catalog(client)).toEqual({
      vatRegistered: true,
      categories: [],
      products: [],
      modifierGroups: [],
    });
  });

  it('เต็มเพดานแล้วเพิ่มไม่ได้ แต่เลิกขายหนึ่งตัวแล้วเพิ่มได้', async () => {
    const { owner: client, shopId } = await openShop();
    await admin(
      `INSERT INTO pos.products (shop_id, id, name, price_satang)
       SELECT $1, uuidv7(), 'สินค้า ' || n, n FROM generate_series(1, 4999) n`,
      [shopId],
    );
    const add = () =>
      client.copy().post('/v1/products', { id: randomUUID(), name: 'ก', priceSatang: 1 });
    const statuses = (await Promise.all([add(), add()])).map(({ status }) => status);
    expect(statuses.sort()).toEqual([201, 409]);
    const { products } = await catalog(client);
    expect(products).toHaveLength(5000);
    expect((await add()).body.code).toBe('catalog_full');
    const [first] = products;
    if (!first) throw new Error('ไม่มีสินค้า');
    expect((await edit(first, { archived: true }, client)).status).toBe(200);
    expect((await add()).status).toBe(201);
  });
});

describe('แก้สินค้า', () => {
  it('แก้ทุกช่องได้ และประวัติบอกเฉพาะช่องที่เปลี่ยนจากเท่าไรเป็นเท่าไร', async () => {
    const product = await addProduct({ costSatang: 2000, barcodes: ['1111', '2222'] });
    const change = {
      name: 'ลาเต้ร้อน',
      priceSatang: 1999,
      costSatang: 2150,
      sku: 'HOT-1',
      unitName: 'แก้ว',
      taxCategory: 'exempt',
      trackStock: true,
      barcodes: ['2222', '3333'],
    };
    const { status, body } = await edit(product, { ...change, isAvailable: true });
    expect(status).toBe(200);
    expect(body).toEqual({ ...product, ...change, rev: expect.any(Number) });
    expect(body.rev).toBeGreaterThan(product.rev);
    const [, updated] = await history(product.id);
    expect(updated).toMatchObject({
      action: 'product.update',
      before: {
        name: 'ลาเต้เย็น',
        price_satang: 6500,
        cost_satang: 2000,
        sku: null,
        unit_name: 'ชิ้น',
        tax_category: 'vat',
        track_stock: false,
        barcodes: ['1111', '2222'],
      },
      after: { price_satang: 1999, cost_satang: 2150, barcodes: ['2222', '3333'] },
    });
    expect(updated?.before).not.toHaveProperty('is_available');
    expect((await addProduct({ barcodes: ['1111'] })).barcodes).toEqual(['1111']);
  });

  it('ค่าเท่าเดิมไม่เปลี่ยน rev และไม่มีประวัติเพิ่ม', async () => {
    const product = await addProduct();
    expect((await edit(product, { priceSatang: 6500 })).body).toEqual(product);
    expect(await history(product.id)).toHaveLength(1);
  });

  it.each([
    { priceSatang: 7000 },
    { costSatang: 100 },
    { barcodes: ['777001'] },
    { isAvailable: false },
  ])('แก้ %j แล้วคนที่ถือค่าเก่าบันทึกทับไม่ได้', async (change) => {
    const product = await addProduct();
    expect((await edit(product, change)).status).toBe(200);
    const late = await edit(product, { name: 'ทับ' });
    expect(late).toMatchObject({ status: 409, body: { code: 'product_changed' } });
    const latest = (await owner.get(`/v1/products/${product.id}`)).body;
    expect(latest).toMatchObject({ ...change, name: 'ลาเต้เย็น' });
    await edit(latest, { isAvailable: true, barcodes: [] });
  });

  it('แก้พร้อมกัน 20 คำขอ สำเร็จคำขอเดียว', async () => {
    const product = await addProduct();
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        edit(product, { priceSatang: index, costSatang: index }, owner.copy()),
      ),
    );
    const won = replies.filter(({ status }) => status === 200);
    expect(won).toHaveLength(1);
    expect(replies.filter(({ body }) => body.code === 'product_changed')).toHaveLength(19);
    expect((await owner.get(`/v1/products/${product.id}`)).body).toEqual(won[0]?.body);
    expect(await history(product.id)).toHaveLength(2);
  });

  it('ต้นทุนเก่ายังอยู่ และค่าล่าสุดคือที่บันทึกหลังสุดแม้แก้ติดกัน', async () => {
    let product = await addProduct({ costSatang: 1 });
    for (const costSatang of [5, 3, 9]) product = (await edit(product, { costSatang })).body;
    expect(product.costSatang).toBe(9);
    const rows = await admin<{ cost: number }>(
      `SELECT cost_satang::int AS cost FROM pos.product_costs WHERE product_id = $1
       ORDER BY effective_from`,
      [product.id],
    );
    expect(rows.map(({ cost }) => cost)).toEqual([1, 5, 3, 9]);
  });

  it('มีรายการสต๊อกแล้วเปลี่ยนวิธีขายไม่ได้ แต่แก้อย่างอื่นได้', async () => {
    const product = await addProduct();
    const changed = await edit(product, { sellBy: 'weight', unitName: 'กก.' });
    expect(changed.status).toBe(200);
    await admin(
      `INSERT INTO pos.stock_movements (shop_id, id, branch_id, product_id, delta_milli, reason,
         source_id, occurred_at)
       SELECT shop_id, uuidv7(), id, $2, 1000, 'receive', uuidv7(), now()
       FROM pos.branches WHERE shop_id = $1`,
      [shop.shopId, product.id],
    );
    expect((await edit(changed.body, { sellBy: 'piece' })).body.code).toBe('sell_by_locked');
    expect((await edit(changed.body, { priceSatang: 42_000 })).status).toBe(200);
  });
});

describe('บาร์โค้ดและรหัสสินค้า', () => {
  it('ซ้ำกับสินค้าที่ยังขายอยู่ไม่ได้ และบอกชื่อสินค้านั้น โดยไม่บันทึกอะไรเลย', async () => {
    const holder = await addProduct({ name: 'คุกกี้', sku: 'CK-1', barcodes: ['88880001'] });
    const other = await addProduct();
    const taken = await edit(other, { priceSatang: 1, barcodes: ['88880001'] });
    expect(taken).toMatchObject({ status: 409, body: { code: 'barcode_taken' } });
    expect(taken.body.message).toContain('คุกกี้');
    const sku = await owner.post('/v1/products', {
      id: randomUUID(),
      name: 'ข',
      priceSatang: 1,
      sku: 'CK-1',
    });
    expect(sku.body).toMatchObject({ code: 'sku_taken', message: expect.stringContaining('คุกกี้') });
    expect((await owner.get(`/v1/products/${other.id}`)).body).toEqual(other);

    expect((await edit(holder, { archived: true })).status).toBe(200);
    expect(
      (await edit(other, { barcodes: ['88880001'], sku: 'CK-1' })).body.barcodes,
      'เลิกขายแล้วใช้เลขเดิมได้',
    ).toEqual(['88880001']);
  });

  it('UPC 12 หลักกับ EAN 13 หลักที่เติม 0 เป็นเลขเดียวกัน', async () => {
    await addProduct({ barcodes: ['012345678905'] });
    const other = await addProduct();
    const { body } = await edit(other, { barcodes: ['0012345678905'] });
    expect(body.code).toBe('barcode_taken');
  });

  it('ใส่เลขเดียวกันให้สินค้าคนละตัวพร้อมกัน ได้คนเดียว', async () => {
    const products = await Promise.all(Array.from({ length: 8 }, () => addProduct()));
    const replies = await Promise.all(
      products.map((product) => edit(product, { barcodes: ['99990001'] }, owner.copy())),
    );
    expect(replies.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(replies.filter(({ body }) => body.code === 'barcode_taken')).toHaveLength(7);
  });
});

describe('เลิกขาย', () => {
  it('หายจากรายการ แก้ต่อหรือส่งคำสั่งเพิ่มเดิมซ้ำไม่ได้ และแถวเดิมยังอยู่ให้บิลเก่า', async () => {
    const product = await addProduct({ barcodes: ['55550001'] });
    expect((await edit({ ...product, rev: 0 }, { archived: true })).status).toBe(409);
    expect((await edit(product, { archived: true })).status).toBe(200);
    const gone = { status: 404, body: { code: 'product_not_found' } };
    expect(await owner.get(`/v1/products/${product.id}`)).toMatchObject(gone);
    expect(await edit(product, { priceSatang: 1 })).toMatchObject(gone);
    const { id, name, priceSatang } = product;
    expect(await owner.post('/v1/products', { id, name, priceSatang })).toMatchObject(gone);
    expect((await catalog()).products.some((item) => item.id === id)).toBe(false);
    expect(
      await admin('SELECT name, price_satang::int FROM pos.products WHERE id = $1', [id]),
    ).toEqual([{ name, price_satang: priceSatang }]);
    expect(await history(id)).toMatchObject([
      { action: 'product.create' },
      { action: 'product.archive', before: { name, barcodes: ['55550001'] } },
    ]);
  });
});

describe('หมวด', () => {
  it('เพิ่ม เปลี่ยนชื่อ เรียง และเลิกใช้ โดยสินค้าย้ายไปไม่มีหมวด', async () => {
    const { owner: client } = await openShop();
    const names = async () => (await catalog(client)).categories.map(({ name }) => name);
    const [a, b, c] = [
      await addCategory('ก', client),
      await addCategory('ข', client),
      await addCategory('ค', client),
    ];
    const again = await client.post('/v1/categories', { id: a.id, name: 'ก' });
    expect(again.body).toEqual(a);
    expect(await names()).toEqual(['ก', 'ข', 'ค']);

    const order = (ids: string[]) => client.put('/v1/categories/order', { ids });
    expect((await order([c.id, a.id, b.id])).status).toBe(200);
    expect(await names()).toEqual(['ค', 'ก', 'ข']);
    for (const ids of [
      [a.id, b.id],
      [a.id, a.id, b.id],
      [a.id, b.id, randomUUID()],
    ]) {
      expect((await order(ids)).body.code).toBe('category_changed');
    }

    const rename = (rev: number) => client.patch(`/v1/categories/${a.id}`, { rev, name: 'กาแฟ' });
    expect((await rename(a.rev)).body.code, 'การเรียงเปลี่ยน rev').toBe('category_changed');
    const latest = (await catalog(client)).categories.find(({ id }) => id === a.id);
    const { body: renamed } = await rename(latest?.rev ?? 0);
    expect(renamed.name).toBe('กาแฟ');

    const product = await addProduct({ categoryId: a.id }, client);
    const archived = await client.patch(`/v1/categories/${a.id}`, {
      rev: renamed.rev,
      archived: true,
    });
    expect(archived.status).toBe(200);
    expect(await names()).toEqual(['ค', 'ข']);
    const { products } = await catalog(client);
    expect(products).toMatchObject([{ id: product.id, categoryId: null }]);
    expect(products[0]?.rev).toBeGreaterThan(product.rev);
    const into = await edit(products[0] ?? product, { categoryId: a.id }, client);
    expect(into).toMatchObject({ status: 404, body: { code: 'category_not_found' } });
    expect((await history(a.id)).map(({ action }) => action)).toEqual([
      'category.create',
      'category.update',
      'category.update',
      'category.archive',
    ]);
  });

  it('เลิกใช้หมวดพร้อมกับแก้สินค้าในหมวด ไม่ค้างรอกันและไม่มีสินค้าหลุดหมวด', async () => {
    const { owner: client } = await openShop();
    for (let round = 0; round < 5; round += 1) {
      const category = await addCategory('ชั่วคราว', client);
      const products = await Promise.all(
        Array.from({ length: 6 }, () => addProduct({ categoryId: category.id }, client)),
      );
      const spare = await addProduct({}, client);
      const replies = await Promise.all([
        ...products.map((product) => edit(product, { priceSatang: 1 }, client.copy())),
        client.copy().patch(`/v1/categories/${category.id}`, { rev: category.rev, archived: true }),
        edit(spare, { categoryId: category.id }, client.copy()),
      ]);
      for (const { status } of replies) expect([200, 404, 409]).toContain(status);
      expect(replies[6]?.status).toBe(200);
      const { products: left } = await catalog(client);
      expect(left.every(({ categoryId }) => categoryId === null)).toBe(true);
    }
  });

  it('มีได้ไม่เกิน 100 หมวด', async () => {
    const { owner: client, shopId } = await openShop();
    await admin(
      `INSERT INTO pos.categories (shop_id, id, name, sort_order)
       SELECT $1, uuidv7(), 'หมวด ' || n, n FROM generate_series(1, 100) n`,
      [shopId],
    );
    const { body } = await client.post('/v1/categories', { id: randomUUID(), name: 'เกิน' });
    expect(body.code).toBe('catalog_full');
  });
});

const option = (name: string, priceSatang = 0, isDefault = false) => ({
  id: randomUUID(),
  name,
  priceSatang,
  isDefault,
  isAvailable: true,
});
const sizeGroup = () => ({
  id: randomUUID(),
  name: 'ขนาด',
  minSelect: 1,
  maxSelect: 1,
  modifiers: [option('แก้วเล็ก'), option('แก้วกลาง', 500, true), option('แก้วใหญ่', 1000)],
});
async function addGroup(values: object = {}, client = owner): Promise<CatalogModifierGroup> {
  const reply = await client.post('/v1/modifier-groups', { ...sizeGroup(), ...values });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return modifierGroupSchema.parse(reply.body);
}
const editGroup = ({ id, ...group }: CatalogModifierGroup, change: object = {}, client = owner) =>
  client.patch(`/v1/modifier-groups/${id}`, { ...group, ...change });
const archiveGroup = (
  { id, rev }: CatalogModifierGroup,
  { affectedProducts = 0, client = owner } = {},
) => client.patch(`/v1/modifier-groups/${id}`, { rev, archived: true, affectedProducts });

describe('กลุ่มตัวเลือก', () => {
  it('ส่งซ้ำพร้อมกันได้กลุ่มเดียว เก็บทุกช่องและลำดับตรงกับที่ส่ง', async () => {
    const body = sizeGroup();
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => owner.copy().post('/v1/modifier-groups', body)),
    );
    expect(replies.map(({ status }) => status)).toEqual([201, 201, 201, 201, 201]);
    const saved = { ...body, rev: expect.any(Number) };
    expect((await catalog()).modifierGroups.filter(({ id }) => id === body.id)).toEqual([saved]);
    expect((await owner.get(`/v1/modifier-groups/${body.id}`)).body).toEqual(saved);
    expect(await history(body.id)).toMatchObject([
      {
        action: 'modifier_group.create',
        after: { name: 'ขนาด', modifiers: [{}, { name: 'แก้วกลาง', price_satang: 500 }, {}] },
      },
    ]);
  });

  it('แก้ราคา สลับลำดับ เพิ่มและเอาตัวเลือกออก ประวัติมีราคาก่อนและหลัง', async () => {
    const group = await addGroup();
    const [small, middle, large] = group.modifiers;
    if (!small || !middle || !large) throw new Error('ไม่ครบ');
    const modifiers = [{ ...large, priceSatang: 1500 }, middle, option('แก้วยักษ์', 2500)];
    const { status, body } = await editGroup(group, { modifiers });
    expect(status).toBe(200);
    expect(body).toEqual({ ...group, modifiers, rev: expect.any(Number) });
    expect(body.rev).toBeGreaterThan(group.rev);
    const [, updated] = await history(group.id);
    expect(updated).toMatchObject({
      action: 'modifier_group.update',
      before: { name: 'ขนาด', modifiers: [{}, {}, { price_satang: 1000 }] },
      after: { modifiers: [{ price_satang: 1500 }, {}, {}] },
    });
    expect(updated?.after).not.toHaveProperty('name');
    // ตัวที่เอาออกยังอยู่ในฐาน และใส่กลับได้ด้วยรหัสเดิม
    const again = await editGroup(body, { modifiers: [...modifiers, small] });
    expect(again.body.modifiers).toHaveLength(4);
  });

  it('ค่าเท่าเดิมไม่เปลี่ยน rev และไม่มีประวัติเพิ่ม', async () => {
    const group = await addGroup();
    expect((await editGroup(group)).body).toEqual(group);
    expect(await history(group.id)).toHaveLength(1);
  });

  it('แก้พร้อมกัน 20 คำขอ สำเร็จคำขอเดียว', async () => {
    const group = await addGroup();
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        editGroup(
          group,
          { modifiers: group.modifiers.map((item) => ({ ...item, priceSatang: index + 1 })) },
          owner.copy(),
        ),
      ),
    );
    const won = replies.filter(({ status }) => status === 200);
    expect(won).toHaveLength(1);
    expect(replies.filter(({ body }) => body.code === 'modifier_group_changed')).toHaveLength(19);
    expect((await owner.get(`/v1/modifier-groups/${group.id}`)).body).toEqual(won[0]?.body);
    expect(await history(group.id)).toHaveLength(2);
  });

  it('ผูกกับสินค้าตามลำดับ และเลิกใช้กลุ่มแล้วหายจากทุกสินค้า', async () => {
    const [size, topping] = [
      await addGroup(),
      await addGroup({ name: 'ท็อปปิง', minSelect: 0, modifiers: [option('ไข่มุก', 1000)] }),
    ];
    const ids = [topping.id, size.id];
    const latte = await addProduct({ modifierGroupIds: ids });
    const tea = await addProduct({ modifierGroupIds: [size.id] });
    expect(latte.modifierGroupIds).toEqual(ids);
    const swapped = await edit(latte, { modifierGroupIds: ids.toReversed() });
    expect(swapped.body.modifierGroupIds).toEqual(ids.toReversed());
    expect((await edit(latte, { name: 'ทับ' })).body.code, 'การผูกเปลี่ยน rev ของสินค้า').toBe(
      'product_changed',
    );
    const removed = await edit(swapped.body, { modifierGroupIds: [] });
    expect((await edit(removed.body, { modifierGroupIds: ids })).body.modifierGroupIds).toEqual(
      ids,
    );

    const outdated = await archiveGroup(size, { affectedProducts: 1 });
    expect(outdated).toMatchObject({
      status: 409,
      body: { code: 'modifier_group_uses_changed', message: expect.stringContaining('2 เมนู') },
    });
    expect((await owner.get(`/v1/modifier-groups/${size.id}`)).status).toBe(200);
    expect((await archiveGroup(size, { affectedProducts: 2 })).status).toBe(200);
    const { products, modifierGroups } = await catalog();
    const groupsOf = (id: string) => products.find((item) => item.id === id)?.modifierGroupIds;
    expect(groupsOf(latte.id)).toEqual([topping.id]);
    expect(groupsOf(tea.id)).toEqual([]);
    expect(modifierGroups.some(({ id }) => id === size.id)).toBe(false);
    const gone = { status: 404, body: { code: 'modifier_group_not_found' } };
    expect(await archiveGroup(size)).toMatchObject(gone);
    expect(await editGroup(size, { name: 'ก' })).toMatchObject(gone);
    expect(await owner.post('/v1/modifier-groups', { ...sizeGroup(), id: size.id })).toMatchObject(
      gone,
    );
    const latest = products.find(({ id }) => id === tea.id) ?? tea;
    expect(await edit(latest, { priceSatang: 1, modifierGroupIds: [size.id] })).toMatchObject(gone);
    expect((await owner.get(`/v1/products/${tea.id}`)).body.priceSatang).toBe(tea.priceSatang);
    expect((await history(size.id)).at(-1)).toMatchObject({
      action: 'modifier_group.archive',
      before: { name: 'ขนาด' },
      after: { affected_products: 2 },
    });
  });

  it('สินค้าที่ขายตามน้ำหนักใช้ตัวเลือกไม่ได้ ไม่ว่าแก้ช่องไหนก่อน', async () => {
    const group = await addGroup();
    const refused = { status: 409, body: { code: 'modifiers_need_piece' } };
    const weight = { sellBy: 'weight', unitName: 'กก.' };
    const linked = { modifierGroupIds: [group.id] };
    const product = await addProduct(linked);
    expect(await edit(product, weight)).toMatchObject(refused);
    expect(await edit(await addProduct(weight), linked)).toMatchObject(refused);
    const body = { id: randomUUID(), name: 'ก', priceSatang: 1, ...weight, ...linked };
    expect(await owner.post('/v1/products', body)).toMatchObject(refused);
    expect((await edit(product, { ...weight, modifierGroupIds: [] })).status).toBe(200);
  });

  it('ใช้รหัสตัวเลือกของกลุ่มอื่นไม่ได้ และมีได้ไม่เกิน 100 กลุ่ม', async () => {
    const { owner: client, shopId } = await openShop();
    const group = await addGroup({}, client);
    const stolen = await client.post('/v1/modifier-groups', {
      ...sizeGroup(),
      modifiers: group.modifiers,
    });
    expect(stolen.status).toBe(400);
    await admin(
      `INSERT INTO pos.modifier_groups (shop_id, id, name, min_select, max_select, sort_order)
       SELECT $1, uuidv7(), 'กลุ่ม ' || n, 0, 1, n FROM generate_series(1, 99) n`,
      [shopId],
    );
    expect((await client.post('/v1/modifier-groups', sizeGroup())).body.code).toBe('catalog_full');
    expect((await archiveGroup(group, { client })).status).toBe(200);
    expect((await client.post('/v1/modifier-groups', sizeGroup())).status).toBe(201);
  });

  it('คนขายและอีกร้านอ่าน แก้ หรือผูกกลุ่มไม่ได้', async () => {
    const group = await addGroup();
    const { device } = await enroll(owner, shop.registerId);
    for (const reply of [
      await device.get(`/v1/modifier-groups/${group.id}`),
      await device.post('/v1/modifier-groups', sizeGroup()),
      await editGroup(group, { name: 'ก' }, device),
      await archiveGroup(group, { client: device }),
    ]) {
      expect(reply).toMatchObject({ status: 401, body: { code: 'owner_required' } });
    }
    const { owner: stranger } = await openShop();
    const body = { id: randomUUID(), name: 'ก', priceSatang: 1, modifierGroupIds: [group.id] };
    for (const reply of [
      await stranger.get(`/v1/modifier-groups/${group.id}`),
      await editGroup(group, { name: 'ก' }, stranger),
      await archiveGroup(group, { client: stranger }),
      await stranger.post('/v1/products', body),
    ]) {
      expect(reply).toMatchObject({ status: 404, body: { code: 'modifier_group_not_found' } });
    }
    expect((await catalog(stranger)).modifierGroups).toEqual([]);
    expect((await owner.get(`/v1/modifier-groups/${group.id}`)).body).toEqual(group);
  });

  it('เครื่องขายดึงได้เฉพาะตัวเลือกที่แก้ และรู้ว่าตัวไหนเป็นค่าตั้งต้น', async () => {
    const group = await addGroup();
    const product = await addProduct({ modifierGroupIds: [group.id] });
    const { device } = await enroll(owner, shop.registerId);
    const pull = async (from: number) =>
      (await device.get(`/v1/sync/pull?from=${from}`)).body as PullResponse;
    let { to, hasMore } = await pull(0);
    while (hasMore) ({ to, hasMore } = await pull(to));
    const [small, middle, large] = group.modifiers;
    if (!small || !middle || !large) throw new Error('ไม่ครบ');
    const { body } = await editGroup(group, {
      modifiers: [small, middle, { ...large, priceSatang: 1200 }],
    });
    const edited = await pull(to);
    expect(edited.modifiers).toMatchObject([{ id: large.id, priceSatang: 1200, isDefault: false }]);
    expect(edited.modifierGroups).toMatchObject([{ id: group.id }]);
    expect((await archiveGroup(body, { affectedProducts: 1 })).status).toBe(200);
    const archived = await pull(edited.to);
    expect(archived.modifiers).toHaveLength(3);
    expect(archived.modifiers.find(({ id }) => id === middle.id)?.isDefault).toBe(true);
    expect(archived.productModifierGroups).toMatchObject([
      { productId: product.id, groupId: group.id, archivedAt: expect.any(String) },
    ]);
  });
});

describe('สิทธิ์', () => {
  it('เครื่องขายที่ไม่มีสิทธิ์เจ้าของอ่านต้นทุนหรือแก้ไม่ได้ ใส่ PIN เจ้าของแล้วแก้ได้และประวัติมีเครื่อง', async () => {
    const product = await addProduct({ costSatang: 123 });
    const { device, deviceId } = await enroll(owner, shop.registerId);
    for (const reply of [
      await device.get('/v1/catalog'),
      await device.get(`/v1/products/${product.id}`),
      await edit(product, { priceSatang: 1 }, device),
    ]) {
      expect(reply).toMatchObject({ status: 401, body: { code: 'owner_required' } });
    }
    await device.post('/v1/auth/pin', { staffId: shop.ownerId, pin: ownerPin });
    expect((await edit(product, { priceSatang: 1 }, device)).status).toBe(200);
    const rows = await admin(
      'SELECT device_id FROM pos.audit_logs WHERE entity_id = $1 ORDER BY id',
      [product.id],
    );
    expect(rows.map((row) => row.device_id)).toEqual([null, deviceId]);
  });

  it('เครื่องขายดึงได้เฉพาะสินค้าที่แก้หรือเลิกขายหลังดึงครั้งก่อน และไม่เห็นต้นทุน', async () => {
    const latte = await addProduct({ priceSatang: 6500, costSatang: 2000 });
    const tea = await addProduct();
    await addProduct({ name: 'ไม่ได้แก้' });
    const { device } = await enroll(owner, shop.registerId);
    const pull = async (from: number) =>
      (await device.get(`/v1/sync/pull?from=${from}`)).body as PullResponse;
    let { to, hasMore } = await pull(0);
    while (hasMore) ({ to, hasMore } = await pull(to));

    await edit(latte, { priceSatang: 7000, costSatang: 2100, barcodes: ['77001122'] });
    await edit(tea, { archived: true });
    const page = await pull(to);
    const { products, productBarcodes } = page;
    expect(products).toHaveLength(2);
    expect(products.find(({ id }) => id === latte.id)).toMatchObject({ priceSatang: 7000 });
    expect(products.find(({ id }) => id === tea.id)?.archivedAt).toEqual(expect.any(String));
    expect(productBarcodes).toMatchObject([{ productId: latte.id, barcode: '77001122' }]);
    expect(JSON.stringify(page)).not.toContain('cost');
  });

  it('แก้แค่ราคา ประวัติยังบอกชื่อสินค้า', async () => {
    const product = await addProduct({ priceSatang: 100 });
    await edit(product, { priceSatang: 200 });
    const [, updated] = await history(product.id);
    expect(updated).toMatchObject({
      before: { name: product.name, price_satang: 100 },
      after: { price_satang: 200 },
    });
  });

  it('ใช้รหัสสินค้าและหมวดของอีกร้านไม่ได้', async () => {
    const category = await addCategory('ของร้านนี้');
    const product = await addProduct({ categoryId: category.id, barcodes: ['12121212'] });
    const { owner: stranger } = await openShop();
    expect((await stranger.get(`/v1/products/${product.id}`)).status).toBe(404);
    expect((await edit(product, { priceSatang: 1 }, stranger)).status).toBe(404);
    const body = { id: randomUUID(), name: 'ก', priceSatang: 1 };
    const borrowed = { ...body, categoryId: category.id };
    expect((await stranger.post('/v1/products', borrowed)).status).toBe(404);
    const archived = { rev: category.rev, archived: true };
    expect((await stranger.patch(`/v1/categories/${category.id}`, archived)).status).toBe(404);
    // เลขเดียวกันใช้ได้ในแต่ละร้าน แม้รหัสสินค้าจะเหมือนกัน
    const same = { ...body, id: product.id, barcodes: ['12121212'] };
    expect((await stranger.post('/v1/products', same)).status).toBe(201);
    expect((await owner.get(`/v1/products/${product.id}`)).body).toEqual(product);
  });
});
