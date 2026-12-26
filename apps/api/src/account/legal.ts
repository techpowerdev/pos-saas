import { createHash } from 'node:crypto';
import {
  effectiveOnProblem,
  type LegalEdition,
  type LegalStatus,
  type OperatorLegal,
  type PublishLegal,
  publishLegalSchema,
  type ShopLegal,
} from '@pos/core';
import type { FastifyInstance } from 'fastify';
import { AppError, type ShopTransaction } from '../platform/index.ts';
import type { AccountDeps } from './account.ts';
import { operatorOf, ownerOf } from './identity.ts';
import { parse } from './validate.ts';

const TODAY = `(now() AT TIME ZONE 'Asia/Bangkok')::date`;
const EDITION_COLUMNS = `e.edition, e.effective_on::text AS "effectiveOn", e.terms,
  e.data_processing AS "dataProcessing", e.privacy`;
/** ฉบับที่ใช้อยู่คือเลขมากที่สุดที่ถึงวันเริ่มใช้แล้ว */
const CURRENT = `(SELECT max(edition) FROM auth.legal_editions WHERE effective_on <= ${TODAY})`;

type Texts = Pick<LegalEdition, 'terms' | 'dataProcessing' | 'privacy'>;

/** ตรวจซ้ำได้ด้วย SHA-256 ของ JSON array ที่มีข้อความทั้งสามตามลำดับนี้ */
const hashTexts = ({ terms, dataProcessing, privacy }: Texts): Buffer =>
  createHash('sha256')
    .update(JSON.stringify([terms, dataProcessing, privacy]))
    .digest();

/** เรียกก่อนสร้างร้าน คืนเลขฉบับที่ต้องบันทึก `null` คือเครื่องพัฒนาที่ยังไม่ประกาศ */
export async function requireAcceptedEdition(
  tx: ShopTransaction,
  accepted: number | undefined,
  signupNeedsLegal: boolean,
): Promise<number | null> {
  const { rows } = await tx.query<{ edition: number | null }>(`SELECT ${CURRENT} AS edition`);
  const current = rows[0]?.edition ?? null;
  if (current === null && signupNeedsLegal) {
    throw new AppError(409, 'signup_closed', 'ยังไม่เปิดรับสมัครร้านใหม่');
  }
  if (current !== (accepted ?? null)) {
    throw new AppError(
      409,
      'legal_changed',
      'ข้อตกลงเพิ่งเปลี่ยน กรุณาอ่านแล้วยอมรับอีกครั้ง ถ้าไม่เห็นข้อตกลง ให้ปิดแล้วเปิดแอปใหม่',
    );
  }
  return current;
}

type Acceptance = { shopId: string; accountId: string; ownerName: string; edition: number };

/** ต้องอยู่ใน transaction เดียวกับแถวที่ทำให้เจ้าของเข้าร้านได้ */
export async function recordAcceptance(tx: ShopTransaction, acceptance: Acceptance): Promise<void> {
  const { shopId, accountId, ownerName, edition } = acceptance;
  const { rowCount } = await tx.query(
    `INSERT INTO auth.legal_acceptances
       (shop_id, edition, account_id, phone_e164, owner_name, texts_hash)
     SELECT $1, e.edition, a.id, a.phone_e164, $3, e.texts_hash
     FROM auth.accounts a, auth.legal_editions e WHERE a.id = $2 AND e.edition = $4`,
    [shopId, accountId, ownerName, edition],
  );
  if (rowCount !== 1) throw new Error('บันทึกการยอมรับข้อตกลงไม่สำเร็จ');
}

async function readEditions(tx: ShopTransaction): Promise<OperatorLegal> {
  const { rows: editions } = await tx.query<
    Omit<OperatorLegal['editions'][number], 'publishedAt'> & { publishedAt: Date }
  >(
    `SELECT edition, effective_on::text AS "effectiveOn", published_at AS "publishedAt",
       published_by AS "publishedBy",
       CASE WHEN edition = ${CURRENT} THEN 'current'
            WHEN effective_on > ${TODAY} AND NOT EXISTS (
              SELECT FROM auth.legal_editions later
              WHERE later.edition > e.edition AND later.effective_on <= e.effective_on
            ) THEN 'scheduled' ELSE 'replaced' END AS status
     FROM auth.legal_editions e ORDER BY edition DESC`,
  );
  const { rows: latest } = await tx.query<LegalEdition>(
    `SELECT ${EDITION_COLUMNS} FROM auth.legal_editions e ORDER BY edition DESC LIMIT 1`,
  );
  const { rows: days } = await tx.query<{ today: string }>(`SELECT ${TODAY}::text AS today`);
  return {
    editions: editions.map((item) => ({ ...item, publishedAt: item.publishedAt.toISOString() })),
    latest: latest[0] ?? null,
    today: days[0]?.today ?? '',
  };
}

async function publish(tx: ShopTransaction, input: PublishLegal, phone: string): Promise<void> {
  // ทำทีละคำขอ คนที่มาทีหลังจึงเห็นฉบับที่เพิ่งประกาศ
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('legal-editions', 0))`);
  const { latest, today } = await readEditions(tx);
  const { lastEdition, effectiveOn } = input;
  const hash = hashTexts(input);
  if ((latest?.edition ?? 0) !== lastEdition) {
    // คำตอบครั้งก่อนหาย แล้วส่งฉบับเดิมซ้ำ
    const isResent =
      latest?.edition === lastEdition + 1 &&
      latest.effectiveOn === effectiveOn &&
      hashTexts(latest).equals(hash);
    if (isResent) return;
    throw new AppError(409, 'legal_outdated', 'มีฉบับใหม่กว่าที่เห็นอยู่ กรุณาตรวจอีกครั้งก่อนประกาศ');
  }
  const problem = effectiveOnProblem(effectiveOn, today);
  if (problem) throw new AppError(400, 'bad_request', problem);
  await tx.query(
    `INSERT INTO auth.legal_editions
       (edition, terms, data_processing, privacy, texts_hash, effective_on, published_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [lastEdition + 1, input.terms, input.dataProcessing, input.privacy, hash, effectiveOn, phone],
  );
}

export function registerLegal(app: FastifyInstance, { auth, signupNeedsLegal }: AccountDeps): void {
  app.get('/v1/legal', { config: { access: 'public' } }, () =>
    auth.withAuth(async (tx): Promise<LegalStatus> => {
      const { rows } = await tx.query<LegalEdition>(
        `SELECT ${EDITION_COLUMNS} FROM auth.legal_editions e WHERE e.edition = ${CURRENT}`,
      );
      const current = rows[0] ?? null;
      return { current, signupOpen: current !== null || !signupNeedsLegal };
    }),
  );

  app.get('/v1/shop/legal', { config: { access: 'owner' } }, (request) => {
    const { shopId } = ownerOf(request);
    return auth.withAuth(async (tx): Promise<ShopLegal> => {
      const { rows } = await tx.query<LegalEdition & { acceptedAt: Date }>(
        `SELECT ${EDITION_COLUMNS}, a.accepted_at AS "acceptedAt"
         FROM auth.legal_acceptances a JOIN auth.legal_editions e ON e.edition = a.edition
         WHERE a.shop_id = $1 ORDER BY a.edition DESC LIMIT 1`,
        [shopId],
      );
      const [row] = rows;
      return { accepted: row ? { ...row, acceptedAt: row.acceptedAt.toISOString() } : null };
    });
  });

  app.get('/v1/operator/legal-editions', { config: { access: 'operator' } }, () =>
    auth.withAuth(readEditions),
  );

  app.post('/v1/operator/legal-editions', { config: { access: 'operator' } }, (request) => {
    const input = parse(publishLegalSchema, request.body);
    const phone = operatorOf(request);
    return auth.withAuth(async (tx) => {
      await publish(tx, input, phone);
      return readEditions(tx);
    });
  });
}
