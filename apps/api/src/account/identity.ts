import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError, type AuthDatabase, type Database } from '../platform/index.ts';
import { readCookie, setCookie } from './cookies.ts';
import { hashToken } from './secrets.ts';

/**
 * ใครเรียก API ได้
 * - public: ทุกคน
 * - account: เจ้าของที่ยืนยันด้วย SMS บนเครื่องตัวเอง แม้ยังไม่มีร้าน
 * - device: เครื่องที่จับคู่แล้ว
 * - device-any: เครื่องที่จับคู่แล้ว รวมเครื่องที่ถูกถอด ใช้กับการส่งบิลค้างและคำขอกู้ร้านเท่านั้น
 * - device-or-owner: เครื่องที่จับคู่แล้ว หรือเจ้าของบนเครื่องใดก็ได้
 * - owner: เจ้าของ ทั้งแบบ PIN และ SMS
 * - owner-otp: เจ้าของที่ยืนยันด้วย SMS เท่านั้น
 * - operator: ทีมงานที่เพิ่งยืนยันด้วย SMS เห็นค่าสมาชิกของทุกร้าน (ADR F4-01)
 */
export type Access =
  | 'public'
  | 'account'
  | 'device'
  | 'device-any'
  | 'device-or-owner'
  | 'owner'
  | 'owner-otp'
  | 'operator';

export type DeviceIdentity = {
  status: 'active' | 'revoked';
  shopId: string;
  deviceId: string;
  registerId: string;
  revokedAt: Date | null;
};
/** เครื่องที่หายอาจอยู่ในมือคนอื่น จึงรับงานค้างและคำขอกู้ร้านได้จำกัด (ADR A4-02) */
export const REVOKED_GRACE_DAYS = 30;
const REVOKED_DEVICE_MS = REVOKED_GRACE_DAYS * 24 * 60 * 60 * 1000;
/** เครื่องที่จับคู่อยู่ หรือถูกถอดไม่เกิน 30 วัน ถ้านานกว่านั้นอาจอยู่กับคนอื่นแล้ว */
export const isRecentDevice = ({ revokedAt }: DeviceIdentity) =>
  !revokedAt || Date.now() - revokedAt.getTime() <= REVOKED_DEVICE_MS;

export type OwnerIdentity = {
  accountId: string;
  method: 'otp' | 'pin';
  expiresAt: Date;
  /** เบอร์ของทีมงาน `null` คือไม่ใช่ทีมงาน และ `stale` คือต้องยืนยันด้วย SMS ใหม่ */
  operator: { phone: string; stale: boolean } | null;
  /** null คือยังไม่ได้สร้างร้าน */
  shop: { shopId: string; staffId: string } | null;
};
export type Identity = { device: DeviceIdentity | null; owner: OwnerIdentity | null };

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
  }
  interface FastifyRequest {
    identity: Identity;
  }
  interface FastifyInstance {
    /** ทุกเส้นทางใต้ /v1 ชุดทดสอบใช้ไล่ลองให้ครบ */
    apiRoutes: { method: string; url: string; access: Access }[];
  }
}

/** Chrome เก็บคุกกี้ไม่เกิน 400 วัน จึงต่ออายุทุกครั้งที่เครื่องติดต่อมา */
const DEVICE_COOKIE_SECONDS = 400 * 24 * 60 * 60;
export const setDeviceCookie = (reply: FastifyReply, token: string) =>
  setCookie(reply, 'device', token, DEVICE_COOKIE_SECONDS);

const NOBODY: Identity = { device: null, owner: null };

type Options = { database: Database; auth: AuthDatabase; operatorPhones: readonly string[] };

/** ทีมงานทำแทนได้ทุกร้าน จึงให้ยืนยันบ่อยกว่าเจ้าของ */
const OPERATOR_SESSION = '12 hours';

/** ต้องเรียกก่อนเพิ่มเส้นทางใด ๆ ใต้ /v1 เส้นทางที่ไม่ประกาศ access ทำให้ระบบไม่เริ่มทำงาน */
export function registerAccess(app: FastifyInstance, options: Options): void {
  // Fastify ไม่รับ object เป็นค่าตั้งต้น ค่าจริงใส่ก่อนถึงตัวจัดการเส้นทางเสมอ
  app.decorateRequest('identity', null as unknown as Identity);

  app.decorate('apiRoutes', []);
  app.addHook('onRoute', ({ method, url, config }) => {
    if (!url.startsWith('/v1/')) return;
    if (!config?.access) throw new Error(`${method} ${url} ไม่ได้ประกาศ config.access`);
    app.apiRoutes.push({ method: String(method), url, access: config.access });
  });

  app.addHook('onRequest', async (request, reply) => {
    const { access } = request.routeOptions.config;
    if (!access) return;
    request.identity = await identify(options, request, reply);
    requireAccess(request.identity, access, shownShopOf(request));
  });
}

/** ร้านที่จอแสดงอยู่ แอปรุ่นก่อน A9 ไม่ส่ง ใช้เทียบอย่างเดียว ไม่ใช้เป็นตัวตน */
const shownShopOf = ({ headers }: FastifyRequest) => headers['x-shown-shop-id'];
type ShownShop = ReturnType<typeof shownShopOf>;

/** อีกแท็บเปลี่ยนไปเข้าร้านอื่นได้ เพราะทุกแท็บใช้คุกกี้เดียวกัน */
function requireShownShop(shown: ShownShop, shopId: string | undefined): void {
  if (shown === undefined || shown === shopId) return;
  throw new AppError(
    409,
    'shop_changed',
    'เบราว์เซอร์นี้เข้าใช้อีกร้านแล้ว รายการนี้ยังไม่ถูกบันทึก กรุณาเปิดแอปใหม่',
  );
}

function requireAccess({ device, owner }: Identity, access: Access, shown: ShownShop): void {
  if (access === 'public') return;
  if (access === 'device' || access === 'device-any') {
    if (device && (device.status === 'active' || access === 'device-any')) {
      requireShownShop(shown, device.shopId);
      return;
    }
    throw device
      ? new AppError(401, 'device_revoked', 'เครื่องนี้ถูกถอดออกจากร้านแล้ว กรุณาติดต่อเจ้าของร้าน')
      : new AppError(401, 'device_required', 'เครื่องนี้ยังไม่ได้จับคู่กับร้าน');
  }
  if (access === 'device-or-owner' && device?.status === 'active') {
    requireShownShop(shown, device.shopId);
    return;
  }
  if (access === 'operator' && owner) {
    if (owner.operator && !owner.operator.stale) return;
    throw owner.operator
      ? new AppError(403, 'otp_required', 'เรื่องนี้ต้องยืนยันด้วยรหัสทาง SMS')
      : new AppError(403, 'operator_required', 'ส่วนนี้สำหรับทีมงาน');
  }
  if (!owner) throw new AppError(401, 'owner_required', 'ส่วนนี้สำหรับเจ้าของร้าน กรุณาเข้าใช้ใหม่');
  if ((access === 'account' || access === 'owner-otp') && owner.method !== 'otp') {
    throw new AppError(403, 'otp_required', 'เรื่องนี้ต้องยืนยันด้วยรหัสทาง SMS');
  }
  if (access === 'account') {
    if (device?.status !== 'active') return;
    throw new AppError(409, 'device_enrolled', 'เครื่องนี้เป็นเครื่องขายของร้านแล้ว');
  }
  requireShownShop(shown, owner.shop?.shopId);
  if (!owner.shop) throw new AppError(409, 'shop_required', 'กรุณาสร้างร้านก่อน');
}

async function identify(
  { database, auth, operatorPhones }: Options,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<Identity> {
  const deviceToken = readCookie(request, 'device');
  const sessionToken = readCookie(request, 'session');
  if (!deviceToken && !sessionToken) return NOBODY;

  const { credential, session } = await auth.withAuth(async (tx) => ({
    credential:
      deviceToken &&
      (
        await tx.query<{ shop_id: string; device_id: string }>(
          `SELECT shop_id, device_id FROM auth.device_credentials
           WHERE token_hash = $1 AND revoked_at IS NULL`,
          [hashToken(deviceToken)],
        )
      ).rows[0],
    session:
      sessionToken &&
      (
        await tx.query<{
          account_id: string;
          method: 'otp' | 'pin';
          expires_at: Date;
          device_id: string | null;
          shop_id: string | null;
          staff_id: string | null;
          phone_e164: string;
          stale: boolean;
        }>(
          `SELECT s.account_id, s.method, s.expires_at, s.device_id, m.shop_id, m.staff_id,
                  a.phone_e164, s.created_at < now() - $2::interval AS stale
           FROM auth.sessions s
           JOIN auth.accounts a ON a.id = s.account_id AND a.disabled_at IS NULL
           LEFT JOIN auth.memberships m ON m.account_id = s.account_id
             AND (s.shop_id IS NULL OR m.shop_id = s.shop_id)
           WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
          [hashToken(sessionToken), OPERATOR_SESSION],
        )
      ).rows[0],
  }));

  let device: DeviceIdentity | null = null;
  if (deviceToken && credential) {
    const { shop_id: shopId, device_id: deviceId } = credential;
    device = await readDevice(database, shopId, deviceId, () =>
      setDeviceCookie(reply, deviceToken),
    );
  }

  // session ที่ออกให้เครื่องขายใช้ได้เฉพาะคู่กับเครื่องนั้น และ session ปกติใช้บนเครื่องขายไม่ได้
  const activeDevice = device?.status === 'active' ? device.deviceId : null;
  const owner: OwnerIdentity | null =
    session && session.device_id === activeDevice
      ? {
          accountId: session.account_id,
          method: session.method,
          expiresAt: session.expires_at,
          // บนเครื่องขายคนอื่นใช้ร่วม จึงไม่เปิดงานของทีมงานแม้ยืนยันด้วย SMS
          operator:
            session.method === 'otp' && !activeDevice && operatorPhones.includes(session.phone_e164)
              ? { phone: session.phone_e164, stale: session.stale }
              : null,
          shop:
            session.shop_id && session.staff_id
              ? { shopId: session.shop_id, staffId: session.staff_id }
              : null,
        }
      : null;
  return { device, owner };
}

/** สถานะใน pos.devices เป็นตัวตัดสินว่าเครื่องยังใช้ได้ */
async function readDevice(
  database: Database,
  shopId: string,
  deviceId: string,
  onSeen: () => void,
): Promise<DeviceIdentity | null> {
  return database.withShop(shopId, async (tx) => {
    const { rows } = await tx.query<{
      register_id: string;
      revoked_at: Date | null;
      stale: boolean;
    }>(
      `SELECT register_id, revoked_at,
              coalesce(last_seen_at < now() - interval '5 minutes', true) AS stale
       FROM pos.devices WHERE id = $1`,
      [deviceId],
    );
    const row = rows[0];
    if (!row) return null;
    if (row.stale && !row.revoked_at) {
      await tx.query('UPDATE pos.devices SET last_seen_at = now() WHERE id = $1', [deviceId]);
      onSeen();
    }
    const status = row.revoked_at ? 'revoked' : 'active';
    const { register_id: registerId, revoked_at: revokedAt } = row;
    return { status, shopId, deviceId, registerId, revokedAt };
  });
}

/** รหัสร้านของเจ้าของที่ล็อกอิน ใช้ในเส้นทางที่ประกาศ owner หรือ owner-otp */
export function ownerOf(request: FastifyRequest): {
  accountId: string;
  shopId: string;
  staffId: string;
  method: 'otp' | 'pin';
} {
  const { owner } = request.identity;
  if (!owner?.shop) throw new Error('เส้นทางนี้ไม่ได้ประกาศว่าเป็นของเจ้าของ');
  return { accountId: owner.accountId, method: owner.method, ...owner.shop };
}

/** เบอร์ของทีมงานที่ทำรายการ ใช้ในเส้นทางที่ประกาศ operator */
export function operatorOf(request: FastifyRequest): string {
  const operator = request.identity.owner?.operator;
  if (!operator) throw new Error('เส้นทางนี้ไม่ได้ประกาศว่าเป็นของทีมงาน');
  return operator.phone;
}

/** รหัสร้านของเครื่องหรือเจ้าของ ใช้ในเส้นทางที่ประกาศ device-or-owner */
export function memberOf(request: FastifyRequest): { shopId: string } {
  const { device } = request.identity;
  return device?.status === 'active' ? device : ownerOf(request);
}

/** ร้านและเครื่องที่ส่งคำขอ ใช้ในเส้นทางที่ประกาศ device */
export function deviceOf(request: FastifyRequest): Omit<DeviceIdentity, 'status'> {
  const { device } = request.identity;
  if (device?.status !== 'active') throw new Error('เส้นทางนี้ไม่ได้ประกาศว่าเป็นของเครื่อง');
  return device;
}

/** ร้านและเครื่องที่ส่งคำขอ รวมเครื่องที่ถูกถอดแล้ว ใช้ในเส้นทางที่ประกาศ device-any */
export function anyDeviceOf(request: FastifyRequest): DeviceIdentity {
  const { device } = request.identity;
  if (!device) throw new Error('เส้นทางนี้ไม่ได้ประกาศว่าเป็นของเครื่อง');
  return device;
}
