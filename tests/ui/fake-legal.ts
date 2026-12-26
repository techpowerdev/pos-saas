import {
  type LegalEdition,
  type LegalStatus,
  type OperatorLegal,
  publishLegalSchema,
  type ShopLegal,
} from '@pos/core';

type Reply = { status?: number; json: unknown };
const refuse = (status: number, code: string, message: string): Reply => ({
  status,
  json: { code, message, requestId: 'req-1' },
});

/** ข้อตกลงในความจำ กฎของเซิร์ฟเวอร์ตัวจริงทดสอบใน tests/image/legal.test.ts */
export class FakeLegal {
  readonly today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  editions: LegalEdition[] = [];
  /** โดเมนจริงที่ยังไม่ประกาศฉบับแรก */
  signupNeedsLegal = false;
  accepted: ShopLegal['accepted'] = null;

  status(): LegalStatus {
    const current = this.editions.findLast(({ effectiveOn }) => effectiveOn <= this.today) ?? null;
    return { current, signupOpen: current !== null || !this.signupNeedsLegal };
  }

  publish(texts: Pick<LegalEdition, 'terms' | 'dataProcessing' | 'privacy'>, on = this.today) {
    this.editions.push({ ...texts, edition: this.editions.length + 1, effectiveOn: on });
  }

  /** `null` คือสร้างร้านต่อได้ */
  accept(edition: unknown): Reply | null {
    const { current, signupOpen } = this.status();
    if (!signupOpen) return refuse(409, 'signup_closed', 'ยังไม่เปิดรับสมัครร้านใหม่');
    if (edition !== current?.edition) return refuse(409, 'legal_changed', 'ข้อตกลงเพิ่งเปลี่ยน');
    this.accepted = current && { ...current, acceptedAt: new Date().toISOString() };
    return null;
  }

  private list(): OperatorLegal {
    const current = this.status().current?.edition ?? 0;
    const editions = this.editions.map(({ edition, effectiveOn }) => ({
      edition,
      effectiveOn,
      publishedAt: new Date().toISOString(),
      publishedBy: '+66812345678',
      status:
        edition === current
          ? ('current' as const)
          : effectiveOn > this.today &&
              !this.editions.some(
                (later) => later.edition > edition && later.effectiveOn <= effectiveOn,
              )
            ? ('scheduled' as const)
            : ('replaced' as const),
    }));
    return {
      editions: editions.reverse(),
      latest: this.editions.at(-1) ?? null,
      today: this.today,
    };
  }

  /** `null` คือไม่ใช่เส้นทางของข้อตกลง */
  handle(path: string, body: Record<string, unknown>, isOperator: boolean): Reply | null {
    if (path === 'GET /v1/shop/legal') return { json: { accepted: this.accepted } };
    if (!path.endsWith(' /v1/operator/legal-editions')) return null;
    if (!isOperator) return refuse(403, 'operator_required', 'ส่วนนี้สำหรับทีมงาน');
    if (path.startsWith('POST')) {
      const { lastEdition, effectiveOn, ...texts } = publishLegalSchema.parse(body);
      if (lastEdition !== this.editions.length) {
        return refuse(409, 'legal_outdated', 'มีฉบับใหม่กว่าที่เห็นอยู่ กรุณาตรวจอีกครั้งก่อนประกาศ');
      }
      this.publish(texts, effectiveOn);
    }
    return { json: this.list() };
  }
}
