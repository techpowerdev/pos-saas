import {
  type AuditLog,
  type DeviceProfile,
  fromJsonNames,
  hashPin,
  type Me,
  type Register,
  type Staff,
  toJsonNames,
} from '@pos/core';
import type { BrowserContext, Route } from 'playwright';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const smsCode = '482915';
export const pairingCode = '47296135';

type Call = { path: string; query: URLSearchParams; body: Record<string, unknown> };
type Reply = { status?: number; json: unknown };

/**
 * เซิร์ฟเวอร์จำลองในความจำ ใช้ทดสอบว่าหน้าจอพาไปถูกที่และแสดงผลถูก
 * กฎของเซิร์ฟเวอร์ตัวจริงทดสอบใน tests/image/account.test.ts
 */
export class FakeApi {
  readonly calls: string[] = [];
  /** ตอบแทนตามปกติ ใช้จำลองข้อผิดพลาด */
  readonly overrides = new Map<string, Reply>();
  me: Me = { device: null, owner: null };
  online = true;
  shopName = 'ร้านสมมติ';
  registers: Register[] = [{ id: id(1), code: '01', name: 'จุดคิดเงิน 1', device: null }];
  /** คนที่เลิกใช้แล้ว */
  archivedStaff: Staff[] = [];
  staff: (Staff & { pin: string })[] = [
    { id: id(11), name: 'เจ้าของสมมติ', role: 'owner', pin: '482915' },
  ];
  discountCapBp = 1000;
  auditLogs: AuditLog[] = [];
  /** ตัวกรองของคำขอประวัติล่าสุด */
  auditQuery: Record<string, string> = {};
  private last = 100;

  async attach(context: BrowserContext): Promise<void> {
    await context.route('**/v1/**', (route) => this.answer(route));
  }

  private async answer(route: Route): Promise<void> {
    if (!this.online) return route.abort('internetdisconnected');
    const request = route.request();
    const url = new URL(request.url());
    const path = `${request.method()} ${url.pathname}`;
    this.calls.push(path);
    const { status = 200, json } =
      this.overrides.get(path) ??
      (await this.handle({
        path,
        query: url.searchParams,
        body: fromJsonNames(request.postDataJSON() ?? {}) as Call['body'],
      }));
    await route.fulfill({ status, json: toJsonNames(json) });
  }

  static refuse(status: number, code: string, message: string): Reply {
    return { status, json: { code, message, requestId: 'req-1' } };
  }

  signInAs(method: 'otp' | 'pin', hasShop = true): void {
    this.me.owner = {
      method,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      shop: hasShop ? { id: id(90), name: this.shopName } : null,
    };
  }

  enrollDevice(registerId = id(1)): Reply {
    const deviceId = id(++this.last);
    this.registers = this.registers.map((register) =>
      register.id === registerId
        ? {
            ...register,
            device: {
              id: deviceId,
              label: 'Android Chrome',
              enrolledAt: new Date().toISOString(),
              lastSeenAt: new Date().toISOString(),
              pendingOps: 0,
            },
          }
        : register,
    );
    this.me = { device: { status: 'active', shopId: id(90), deviceId, registerId }, owner: null };
    return { status: 201, json: { shopId: id(90), branchId: id(80), registerId, deviceId } };
  }

  private async profile(): Promise<DeviceProfile> {
    const register = this.registers.find((item) => item.device) ?? this.registers[0];
    if (!register) throw new Error('ไม่มีจุดคิดเงิน');
    return {
      shop: {
        id: id(90),
        name: this.shopName,
        businessType: 'cafe',
        discountCapBp: this.discountCapBp,
      },
      register: { id: register.id, branchId: id(80), code: register.code, name: register.name },
      device: { id: this.me.device?.deviceId ?? id(0), label: 'Android Chrome' },
      // จำนวนรอบน้อยเพื่อให้ชุดทดสอบเร็ว จำนวนรอบจริงอยู่ในข้อความ hash
      staff: await Promise.all(
        this.staff.map(async ({ pin, ...person }) => ({
          ...person,
          pinHash: await hashPin(pin, 1000),
        })),
      ),
    };
  }

  private async handle({ path, query, body }: Call): Promise<Reply> {
    const ok: Reply = { json: { status: 'ok' } };
    const find = () => this.staff.find((person) => path.endsWith(person.id));
    switch (path) {
      case 'GET /v1/me':
        return { json: this.me };
      case 'GET /v1/device':
        return this.me.device?.status === 'active'
          ? { json: await this.profile() }
          : FakeApi.refuse(401, 'device_revoked', 'เครื่องนี้ถูกถอดออกจากร้านแล้ว');
      case 'POST /v1/auth/otp':
        return { json: { challengeId: id(++this.last) } };
      case 'POST /v1/auth/otp/verify':
        if (body.code !== smsCode) return FakeApi.refuse(400, 'otp_wrong', 'รหัสไม่ถูกต้อง');
        this.signInAs('otp', this.me.device !== null);
        return ok;
      case 'POST /v1/auth/pin':
        if (!this.staff.some((person) => person.id === body.staffId && person.pin === body.pin)) {
          return FakeApi.refuse(400, 'pin_wrong', 'PIN ไม่ถูกต้อง');
        }
        this.signInAs('pin');
        return ok;
      case 'POST /v1/auth/logout':
        this.me.owner = null;
        return ok;
      case 'POST /v1/shops':
        this.shopName = String(body.name);
        this.staff = [
          { id: id(11), name: String(body.ownerName), role: 'owner', pin: String(body.pin) },
        ];
        this.signInAs('otp');
        return { status: 201, json: { id: id(90), name: this.shopName } };
      case 'POST /v1/devices/enroll':
        if (this.me.device?.status === 'active') {
          return FakeApi.refuse(409, 'device_enrolled', 'เครื่องนี้จับคู่อยู่แล้ว');
        }
        return 'code' in body && body.code !== pairingCode
          ? FakeApi.refuse(400, 'code_wrong', 'รหัสไม่ถูกต้องหรือหมดอายุ')
          : this.enrollDevice();
    }
    if (!this.me.owner) return FakeApi.refuse(401, 'owner_required', 'กรุณาเข้าใช้ใหม่');
    if (path === 'GET /v1/registers') return { json: { registers: this.registers } };
    if (path === 'GET /v1/staff') {
      const archived = this.archivedStaff.map((person) => ({ ...person, archived: true }));
      const all = query.get('include_archived') === 'true';
      return { json: { staff: [...this.staff, ...(all ? archived : [])] } };
    }
    if (path === 'GET /v1/shop/settings') return { json: { discountCapBp: this.discountCapBp } };
    if (path === 'PATCH /v1/shop/settings') {
      this.discountCapBp = Number(body.discountCapBp);
      return { json: { discountCapBp: this.discountCapBp } };
    }
    if (path === 'GET /v1/audit-logs') {
      this.auditQuery = Object.fromEntries(query);
      const start = this.auditLogs.findIndex((entry) => entry.id === query.get('cursor')) + 1;
      const entries = this.auditLogs.slice(start, start + 50);
      const more = this.auditLogs.length > start + 50;
      return { json: { entries, nextCursor: more ? entries.at(-1)?.id : null } };
    }
    if (path === 'POST /v1/staff') {
      const added = { id: id(++this.last), name: String(body.name), role: 'cashier' } as const;
      this.staff.push({ ...added, pin: String(body.pin) });
      return { status: 201, json: added };
    }
    const needsOtp =
      !path.startsWith('PATCH /v1/staff/') || (find()?.role === 'owner' && 'pin' in body);
    if (needsOtp && this.me.owner.method !== 'otp') {
      return FakeApi.refuse(403, 'otp_required', 'เรื่องนี้ต้องยืนยันด้วยรหัสทาง SMS');
    }
    const person = find();
    if (person) {
      if (body.archived) {
        this.staff = this.staff.filter((item) => item !== person);
        this.archivedStaff.push(person);
      }
      if (body.pin) person.pin = String(body.pin);
      return { json: person };
    }
    if (path === 'POST /v1/registers') {
      const code = String(this.registers.length + 1).padStart(2, '0');
      const added = { id: id(++this.last), code, name: String(body.name), device: null };
      this.registers.push(added);
      return { status: 201, json: added };
    }
    if (path === 'POST /v1/devices/enrollment-codes') {
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      return { json: { code: pairingCode, expiresAt } };
    }
    if (path.endsWith('/revoke')) {
      this.registers = this.registers.map((register) => ({ ...register, device: null }));
      if (this.me.device) {
        // สิทธิ์เจ้าของบนเครื่องขายผูกกับเครื่อง จึงจบไปด้วย
        this.me.device.status = 'revoked';
        this.me.owner = null;
      }
      return ok;
    }
    return FakeApi.refuse(404, 'not_found', path);
  }
}
