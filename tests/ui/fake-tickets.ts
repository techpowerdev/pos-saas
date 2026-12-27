import {
  type ClaimResult,
  claimTicketSchema,
  type OrderCreate,
  type PushedOperation,
  type TicketChanges,
  ticketCancelSchema,
  ticketMoveSchema,
  ticketOrderSchema,
  unpaidMilli,
} from '@pos/core';

type Row<Name extends 'tickets' | 'items' | 'cancels' | 'settlements'> =
  TicketChanges[Name][number] & { rev: number };
type Reply = { status?: number; json: unknown };
/** เครื่องที่ส่งคำขอ ชื่อใช้แสดงในเครื่องอื่น */
export type FakeStation = {
  deviceId: string;
  registerName: string;
  staffName: (id: string) => string;
};

/**
 * โต๊ะของร้านบนเซิร์ฟเวอร์จำลอง หลายเครื่องใช้ตัวเดียวกันได้
 * กฎของเซิร์ฟเวอร์ตัวจริงทดสอบใน tests/image/shared-tickets.test.ts
 */
export class FakeTickets {
  private rev = 0;
  readonly tickets = new Map<string, Row<'tickets'>>();
  readonly items = new Map<string, Row<'items'>>();
  readonly cancels: Row<'cancels'>[] = [];
  readonly settlements: Row<'settlements'>[] = [];
  /** จำนวนครั้งที่ถูกถาม */
  polls = 0;
  /** โต๊ะและเครื่องที่ถูกจองหรือเลิกจองสำเร็จ ตามลำดับ */
  readonly claims: string[] = [];
  /** การย้ายที่ได้รับ ตามลำดับ */
  readonly moves: string[] = [];

  private rootOf(ticketId: string): Row<'tickets'> | undefined {
    const ticket = this.tickets.get(ticketId);
    return ticket?.mergedInto ? this.tickets.get(ticket.mergedInto) : ticket;
  }

  private leftOf(item: Row<'items'>): number {
    const sum = (rows: readonly { itemId: string; qtyMilli: number }[]) =>
      rows.reduce((total, row) => total + (row.itemId === item.id ? row.qtyMilli : 0), 0);
    return unpaidMilli({
      orderedMilli: item.qtyMilli,
      cancelledMilli: sum(this.cancels),
      settledMilli: sum(this.settlements),
    });
  }

  /** ชื่อและจำนวนที่ยังไม่จ่ายของแต่ละโต๊ะ */
  left(tableName: string): string[] {
    return [...this.items.values()]
      .filter((item) => this.rootOf(item.ticketId)?.tableName === tableName)
      .filter((item) => this.leftOf(item) > 0)
      .map((item) => `${item.line.name} ${this.leftOf(item) / 1000}`);
  }

  private refresh(root: Row<'tickets'>): void {
    const rows = [...this.items.values()].filter(
      (item) => this.rootOf(item.ticketId)?.id === root.id,
    );
    const isOpen = rows.some((item) => this.leftOf(item) > 0);
    const next = { ...root, rev: this.rev, isOpen, ...(!isOpen && { claim: null }) };
    const other = [...this.tickets.values()].find(
      ({ id, tableId, isOpen }) => isOpen && tableId === root.tableId && id !== root.id,
    );
    if (!isOpen || !other) {
      this.tickets.set(root.id, next);
      return;
    }
    for (const ticket of this.tickets.values()) {
      if (ticket.id !== root.id && ticket.mergedInto !== root.id) continue;
      const merged = { rev: this.rev, mergedInto: other.id, isOpen: false, claim: null };
      this.tickets.set(ticket.id, { ...ticket, ...merged });
    }
    this.tickets.set(other.id, { ...other, rev: this.rev });
  }

  /** งานที่ไม่มีผลก็ให้เลขใหม่ เครื่องที่ย้ายไปก่อนจึงได้ที่อยู่จริง */
  private move(ticketId: string, payload: unknown, by: FakeStation): void {
    const { from, to, into } = ticketMoveSchema.parse(payload);
    const { rev } = this;
    const root = this.rootOf(ticketId);
    if (!root) throw new Error('เซิร์ฟเวอร์จำลองต้องได้งานสั่งก่อนงานย้าย');
    const seen = into && this.rootOf(into.ticketId);
    const target = seen?.isOpen
      ? seen
      : [...this.tickets.values()].find(({ tableId, isOpen }) => isOpen && tableId === to.id);
    const isPaying = [root, target].some(
      (ticket) => ticket?.claim && ticket.claim.deviceId !== by.deviceId,
    );
    const isSkipped =
      root.tableId !== from.id || target?.id === root.id || !root.isOpen || isPaying;
    this.moves.push(`${from.name} ไป ${to.name}${isSkipped ? ' ไม่มีผล' : ''}`);
    if (isSkipped) this.tickets.set(root.id, { ...root, rev });
    else if (!target)
      this.tickets.set(root.id, { ...root, rev, tableId: to.id, tableName: to.name });
    else {
      for (const ticket of this.tickets.values()) {
        if (ticket.id !== root.id && ticket.mergedInto !== root.id) continue;
        const merged = { rev, mergedInto: target.id, isOpen: false, claim: null };
        this.tickets.set(ticket.id, { ...ticket, ...merged });
      }
      this.tickets.set(target.id, { ...target, rev });
    }
  }

  /** ส่วนที่เกินนับเป็นชิ้นที่เหมือนกันจากรอบอื่น (ADR R5-02) */
  private settle(orderId: string, itemId: string, qtyMilli: number): void {
    const { rev } = this;
    const item = this.items.get(itemId);
    const paid = this.settlements.reduce(
      (total, row) => total + (row.itemId === itemId ? row.qtyMilli : 0),
      0,
    );
    let excess = item ? Math.max(0, paid + qtyMilli - item.qtyMilli) : 0;
    for (const same of item ? this.items.values() : []) {
      const isSame =
        same.id !== itemId &&
        this.rootOf(same.ticketId) === this.rootOf(item?.ticketId ?? '') &&
        JSON.stringify(same.line) === JSON.stringify(item?.line);
      const moved = isSame ? Math.min(excess, this.leftOf(same)) : 0;
      if (moved <= 0) continue;
      this.settlements.push({ orderId, itemId: same.id, qtyMilli: moved, rev });
      excess -= moved;
      qtyMilli -= moved;
    }
    if (qtyMilli > 0) this.settlements.push({ orderId, itemId, qtyMilli, rev });
  }

  receive({ type, opId, entityId, occurredAt, payload }: PushedOperation, by: FakeStation): void {
    if (!['ticket.order', 'ticket.cancel', 'ticket.move', 'order.create'].includes(type)) return;
    this.rev += 1;
    const { rev } = this;
    let changed: string[] = [entityId];
    if (type === 'ticket.order') {
      const { table, openedBy, openedAt, orderedBy, items } = ticketOrderSchema.parse(payload);
      if (!this.tickets.has(entityId)) {
        this.tickets.set(entityId, {
          ...{ id: entityId, tableId: table.id, tableName: table.name, openedBy, openedAt, rev },
          ...{ mergedInto: null, isOpen: false, claim: null },
        });
      }
      items.forEach((item, position) => {
        this.items.set(item.id, {
          ...item,
          ...{ ticketId: entityId, roundId: opId, position, orderedBy, orderedAt: occurredAt, rev },
          registerName: by.registerName,
          tableName: table.name,
        });
      });
    } else if (type === 'ticket.move') {
      this.move(entityId, payload, by);
    } else if (type === 'ticket.cancel') {
      const { items, reason, cancelledBy } = ticketCancelSchema.parse(payload);
      for (const { id, itemId, qtyMilli } of items) {
        this.cancels.push({
          ...{ id, itemId, qtyMilli, reason, cancelledBy, cancelledAt: occurredAt, rev },
        });
      }
    } else {
      // บางชุดทดสอบส่งบิลย่อที่มีไม่ครบทุกช่อง
      const { ticketItems = [] } = (payload ?? {}) as Partial<OrderCreate>;
      for (const { itemId, qtyMilli } of ticketItems) {
        this.settle(entityId, itemId, qtyMilli);
      }
      changed = ticketItems.flatMap(({ itemId }) => this.items.get(itemId)?.ticketId ?? []);
    }
    for (const root of new Set(changed.map((id) => this.rootOf(id)))) {
      if (!root) continue;
      // เหมือนเซิร์ฟเวอร์จริง บิลเลิกเฉพาะการจองของเครื่องที่ส่ง
      const isOwnClaim = type === 'order.create' && root.claim?.deviceId === by.deviceId;
      this.refresh(isOwnClaim ? { ...root, claim: null } : root);
    }
  }

  changes(since: number): TicketChanges {
    const isFull = since === 0 || since > this.rev;
    const isOpen = (ticketId: string) => this.rootOf(ticketId)?.isOpen === true;
    const isOpenItem = ({ itemId }: { itemId: string }) =>
      isOpen(this.items.get(itemId)?.ticketId ?? '');
    const from = isFull ? 0 : since;
    const pick = <T extends { rev: number }>(rows: Iterable<T>, isShown: (row: T) => boolean) =>
      [...rows]
        .filter((row) => row.rev > from && isShown(row))
        .map(({ rev: _rev, ...row }) => structuredClone(row));
    return {
      rev: this.rev,
      isFull,
      tickets: pick(this.tickets.values(), ({ id }) => !isFull || isOpen(id)),
      items: pick(this.items.values(), ({ ticketId }) => isOpen(ticketId)),
      cancels: pick(this.cancels, isOpenItem),
      settlements: pick(this.settlements, isOpenItem),
    };
  }

  private claim(ticketId: string, input: unknown, by: FakeStation): Reply {
    const { since, staffId, takeOver } = claimTicketSchema.parse(input);
    const root = this.rootOf(ticketId);
    if (!root) return { status: 404, json: { code: 'ticket_not_found', message: '' } };
    const { claim } = root;
    const isOthers = claim && claim.deviceId !== by.deviceId;
    const hasSeen =
      takeOver?.deviceId === claim?.deviceId && takeOver?.claimedAt === claim?.claimedAt;
    const isClaimed = root.isOpen && (!isOthers || hasSeen);
    if (isClaimed) {
      this.rev += 1;
      const { deviceId, registerName } = by;
      this.claims.push(`${root.tableName} ${registerName}`);
      this.tickets.set(root.id, {
        ...root,
        rev: this.rev,
        claim: {
          ...{ deviceId, registerName, staffName: by.staffName(staffId) },
          claimedAt: new Date().toISOString(),
        },
      });
    }
    return { json: { isClaimed, changes: this.changes(since) } satisfies ClaimResult };
  }

  /** `null` คือไม่ใช่เส้นทางของโต๊ะที่เปิดอยู่ */
  handle(path: string, query: URLSearchParams, body: unknown, by: FakeStation): Reply | null {
    if (path === 'GET /v1/tickets') {
      this.polls += 1;
      return { json: this.changes(Number(query.get('since'))) };
    }
    const [, method, ticketId = ''] = /^(\w+) \/v1\/tickets\/([^/]+)\/claim$/.exec(path) ?? [];
    if (method === 'POST') return this.claim(ticketId, body, by);
    if (method !== 'DELETE') return null;
    const root = this.rootOf(ticketId);
    const claimedAt = query.get('claimed_at');
    const isReleased =
      root?.claim?.deviceId === by.deviceId &&
      (claimedAt === null || root.claim.claimedAt === claimedAt);
    if (root && isReleased) {
      this.rev += 1;
      this.claims.push(`${root.tableName} เลิก`);
      this.tickets.set(root.id, { ...root, rev: this.rev, claim: null });
    }
    return { json: { isReleased } };
  }
}
