import {
  type CreateStockMovement,
  createStockMovementSchema,
  type StockHistory,
  type StockMove,
  type StockResult,
  stockDelta,
  stockHistorySchema,
  type TicketItemAmounts,
  unpaidMilli,
} from '@pos/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { audit, memberOf, ownerOf, parse } from '../account/index.ts';
import { AppError, type Database, type ShopTransaction } from '../platform/index.ts';
import { unpaidStockSql } from '../restaurant/index.ts';
import { idParams } from './edit.ts';

const HISTORY_ROWS = 20;

type StockEntry = {
  id: string;
  shopId: string;
  deviceId?: string | undefined;
  branchId: string;
  occurredAt: string;
  move: StockMove;
};
type Context = {
  id: string;
  name: string;
  unit_name: string;
  cost: string | null;
  staff_role: string | null;
  approver_role: string | null;
};

/**
 * ทางเดียวที่คนปรับสต๊อก เขียนรายการและประวัติใน transaction ของผู้เรียก
 * คืนชื่อช่องที่อ้างถึงสิ่งที่ไม่มีในร้าน หรือบอกว่าการนับนี้มีครั้งที่ใหม่กว่าแล้วหรือไม่
 * ผิดสิทธิ์ก็ยังรับ เพราะของขยับไปแล้ว ประวัติจะบอกว่าไม่มีผู้อนุมัติ
 */
export async function recordStockMove(
  tx: ShopTransaction,
  { id, shopId, deviceId, branchId, occurredAt, move }: StockEntry,
): Promise<{ missing: 'productId' | 'staffId' | 'approvedBy' } | { superseded: boolean }> {
  const { kind, productId, qtyMilli, staffId, approvedBy } = move;
  const { rows } = await tx.query<Context>(
    `SELECT p.id, p.name, p.unit_name,
       (SELECT c.cost_satang FROM pos.product_costs c
        WHERE c.product_id = p.id AND c.effective_from <= $4
        ORDER BY c.effective_from DESC LIMIT 1) AS cost,
       (SELECT role FROM pos.staff WHERE id = $2) AS staff_role,
       (SELECT role FROM pos.staff WHERE id = $3) AS approver_role
     FROM pos.products p WHERE p.id = $1`,
    [productId, staffId, approvedBy, occurredAt],
  );
  const context = rows[0];
  if (!context) return { missing: 'productId' };
  if (!context.staff_role) return { missing: 'staffId' };
  if (approvedBy && !context.approver_role) return { missing: 'approvedBy' };

  const change =
    kind === 'count'
      ? await countChange(tx, { shopId, branchId, productId, qtyMilli, occurredAt })
      : { deltaMilli: stockDelta(move) ?? 0 };
  const countedMilli = kind === 'count' ? qtyMilli : null;
  // ฐานข้อมูลไม่รับรายการที่เป็น 0 เว้นแต่การนับ ซึ่งเป็นจุดตั้งต้นของยอดแม้ได้เท่าเดิม
  if (change.deltaMilli !== 0 || countedMilli !== null) {
    await tx.query(
      `INSERT INTO pos.stock_movements
         (shop_id, id, branch_id, product_id, delta_milli, reason, source_id, unit_cost_satang,
          note, staff_id, occurred_at, counted_milli)
       VALUES ($1, $2, $3, $4, $5, $6, $2, $7, $8, $9, $10, $11)`,
      [
        shopId,
        id,
        branchId,
        productId,
        change.deltaMilli,
        kind,
        context.cost,
        kind === 'count' ? 'นับใหม่' : null,
        staffId,
        occurredAt,
        countedMilli,
      ],
    );
  }
  await audit(tx, {
    shopId,
    deviceId,
    staffId,
    approvedBy: context.approver_role === 'owner' ? approvedBy : null,
    action: `stock.${kind}`,
    entity: 'stock_movement',
    entityId: id,
    after: {
      product_id: context.id,
      name: context.name,
      unit_name: context.unit_name,
      qty_milli: qtyMilli,
      delta_milli: change.deltaMilli,
      ...('superseded' in change && { superseded: change.superseded }),
      needs_approval: kind === 'count' && context.staff_role !== 'owner',
    },
    occurredAt,
  });
  return { superseded: 'superseded' in change && change.superseded };
}

type Count = {
  shopId: string;
  branchId: string;
  productId: string;
  qtyMilli: number;
  occurredAt: string;
};

/**
 * ส่วนต่างจากยอดที่ระบบรู้ ณ เวลาที่นับ ใช้บอกในประวัติ ส่วนยอดคงเหลือฐานข้อมูลคิดจากจำนวนที่นับ (ADR D6-01)
 * ถ้ามีการนับที่ใหม่กว่าแล้ว ครั้งนี้ไม่เปลี่ยนยอด
 * เวลาที่ล้ำหน้าเวลาที่เซิร์ฟเวอร์ได้รับมาจากนาฬิกาที่ผิด จึงใช้เวลาที่ได้รับแทนทุกที่
 */
async function countChange(
  tx: ShopTransaction,
  { shopId, branchId, productId, qtyMilli, occurredAt }: Count,
): Promise<{ deltaMilli: number; superseded: boolean }> {
  // นับสินค้าเดียวกันพร้อมกันต้องรอกัน ไม่งั้นต่างคนต่างหักส่วนต่างเดียวกัน
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('count:' || $1 || $2, 0))", [
    shopId,
    productId,
  ]);
  const { rows } = await tx.query<{
    delta: string;
    superseded: boolean;
    unpaid: TicketItemAmounts[];
  }>(
    `SELECT $4::bigint
       - coalesce((SELECT on_hand_milli FROM pos.stock_balances
                   WHERE branch_id = $3 AND product_id = $2), 0)
       + coalesce((SELECT sum(delta_milli) FROM pos.stock_movements
                   WHERE branch_id = $3 AND product_id = $2
                     AND least(occurred_at, received_at) > least($5::timestamptz, now())), 0) AS delta,
       EXISTS (SELECT 1 FROM pos.audit_logs
               WHERE action = 'stock.count'
                 AND least(occurred_at, received_at) > least($5::timestamptz, now())
                 AND after->>'product_id' = $2::uuid::text) AS superseded,
       ${unpaidStockSql(
         `coalesce((SELECT counted_at FROM pos.stock_balances
                    WHERE branch_id = $3 AND product_id = $2), '-infinity')`,
         '$5',
       )} AS unpaid`,
    [shopId, productId, branchId, qtyMilli, occurredAt],
  );
  const [row] = rows;
  if (!row) throw new Error('อ่านยอดก่อนนับไม่ได้');
  if (row.superseded) return { deltaMilli: 0, superseded: true };
  // ของที่โต๊ะสั่งก่อนนับไม่อยู่บนชั้นแล้ว จึงไม่ใช่ของขาด (ADR D7-01)
  // ที่สั่งก่อนการนับครั้งก่อน ครั้งนั้นไม่ได้นับรวมอยู่แล้ว
  const unpaid = row.unpaid.reduce((total, amounts) => total + unpaidMilli(amounts), 0);
  return { deltaMilli: Number(row.delta) + unpaid, superseded: false };
}

/** สาขาของจุดคิดเงินที่ใช้อยู่ มือถือที่ไม่ได้จับคู่ใช้สาขาแรก เพราะยังมีได้สาขาเดียว */
export async function readBranchId(tx: ShopTransaction, request: FastifyRequest): Promise<string> {
  const { device } = request.identity;
  const { rows } =
    device?.status === 'active'
      ? await tx.query<{ id: string }>('SELECT branch_id AS id FROM pos.registers WHERE id = $1', [
          device.registerId,
        ])
      : await tx.query<{ id: string }>('SELECT id FROM pos.branches ORDER BY id LIMIT 1');
  if (!rows[0]) throw new Error('ร้านไม่มีสาขา');
  return rows[0].id;
}

async function readOnHand(
  tx: ShopTransaction,
  branchId: string,
  productId: string,
): Promise<number> {
  const { rows } = await tx.query<{ on_hand: string }>(
    `SELECT on_hand_milli AS on_hand FROM pos.stock_balances
     WHERE branch_id = $1 AND product_id = $2`,
    [branchId, productId],
  );
  return Number(rows[0]?.on_hand ?? 0);
}

/** ผลของรายการที่เคยส่งมาแล้ว `null` คือยังไม่เคย รหัสเดิมแต่เนื้อหาใหม่ไม่รับ */
async function readSent(
  tx: ShopTransaction,
  { id, kind, productId, qtyMilli }: CreateStockMovement,
): Promise<{ superseded: boolean } | null> {
  // นับได้เท่าเดิมไม่มีรายการสต๊อก จึงดูจากประวัติ ซึ่งเขียนทุกครั้ง
  const { rows } = await tx.query<{ same: boolean; superseded: boolean }>(
    `SELECT action = $2 AND after->>'product_id' = $3::uuid::text
         AND (after->>'qty_milli')::bigint = $4 AS same,
       coalesce((after->>'superseded')::boolean, false) AS superseded
     FROM pos.audit_logs WHERE entity = 'stock_movement' AND entity_id = $1`,
    [id, `stock.${kind}`, productId, qtyMilli],
  );
  const sent = rows[0];
  if (sent && !sent.same) {
    throw new AppError(
      409,
      'stock_movement_conflict',
      'รายการนี้บันทึกไปแล้วด้วยค่าอื่น กรุณาเปิดใหม่แล้วลองอีกครั้ง',
    );
  }
  return sent ?? null;
}

/** งานจากเครื่องที่ใส่เศษมายังรับ เพราะของขยับไปแล้ว ส่วนมือถือยังแก้ค่าได้ทันที */
async function requireWholePieces(
  tx: ShopTransaction,
  { productId, qtyMilli }: Pick<StockMove, 'productId' | 'qtyMilli'>,
): Promise<void> {
  if (qtyMilli % 1000 === 0) return;
  const { rows } = await tx.query<{ sell_by: string }>(
    'SELECT sell_by FROM pos.products WHERE id = $1',
    [productId],
  );
  if (rows[0]?.sell_by === 'piece') {
    throw new AppError(400, 'bad_request', 'สินค้าที่ขายเป็นชิ้นต้องใส่เป็นจำนวนเต็ม');
  }
}

const productNotFound = () => new AppError(404, 'product_not_found', 'ไม่พบสินค้านี้ในร้าน');

export function registerStock(app: FastifyInstance, database: Database): void {
  app.get(
    '/v1/products/:id/stock-movements',
    { config: { access: 'device-or-owner' } },
    (request) => {
      const { id } = parse(idParams, request.params);
      return database.withShop(memberOf(request).shopId, async (tx): Promise<StockHistory> => {
        const branchId = await readBranchId(tx, request);
        const product = await tx.query('SELECT 1 FROM pos.products WHERE id = $1', [id]);
        if (!product.rowCount) throw productNotFound();
        const { rows } = await tx.query<{ delta: string; counted: string | null; at: Date }>(
          `SELECT m.id, m.reason, m.delta_milli AS delta, m.counted_milli AS counted, s.name AS "staffName",
                  m.occurred_at AS at
           FROM pos.stock_movements m LEFT JOIN pos.staff s ON s.id = m.staff_id
           WHERE m.product_id = $1 AND m.branch_id = $2
           ORDER BY m.occurred_at DESC, m.id DESC LIMIT ${HISTORY_ROWS}`,
          [id, branchId],
        );
        return stockHistorySchema.parse({
          onHandMilli: await readOnHand(tx, branchId, id),
          movements: rows.map(({ delta, counted, at, ...row }) => ({
            ...row,
            deltaMilli: Number(delta),
            countedMilli: counted === null ? null : Number(counted),
            occurredAt: at.toISOString(),
          })),
        });
      });
    },
  );

  app.post('/v1/stock-movements', { config: { access: 'owner' } }, async (request, reply) => {
    const movement = parse(createStockMovementSchema, request.body);
    const { id, ...values } = movement;
    const { shopId, staffId } = ownerOf(request);
    const result = await database.withShop(shopId, async (tx): Promise<StockResult> => {
      const branchId = await readBranchId(tx, request);
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('stock:' || $1, 0))", [id]);
      const sent = await readSent(tx, movement);
      let superseded = sent?.superseded ?? false;
      if (!sent) {
        await requireWholePieces(tx, values);
        // ใช้เวลาของเซิร์ฟเวอร์ เพราะมือถือต่อเน็ตอยู่ และนาฬิกาอาจไม่ตรงกับเครื่องขาย
        const { rows } = await tx.query<{ now: Date }>('SELECT clock_timestamp() AS now');
        const recorded = await recordStockMove(tx, {
          id,
          shopId,
          deviceId: request.identity.device?.deviceId,
          branchId,
          occurredAt: (rows[0]?.now ?? new Date()).toISOString(),
          move: { ...values, staffId, approvedBy: null },
        });
        if ('missing' in recorded) throw productNotFound();
        superseded = recorded.superseded;
      }
      return { onHandMilli: await readOnHand(tx, branchId, values.productId), superseded };
    });
    return reply.status(201).send(result);
  });
}
