import {
  checkRecoverySchema,
  completeRecoverySchema,
  linkRecoverySchema,
  type OperatorRecoveryDetail,
  openRecoverySchema,
  phoneEnd,
  type RecoveryStatus,
  recoveryPhoneSchema,
  rejectRecoverySchema,
  settleObjectionSchema,
} from '@pos/core';

type Reply = { status?: number; json: unknown };
type Body = Record<string, unknown>;
type Mine = NonNullable<RecoveryStatus['mine']>;

const DAY_MS = 86_400_000;
const refuse = (status: number, code: string, message: string): Reply => ({
  status,
  json: { code, message, requestId: 'req-1' },
});

export const requestCode = '48217730';
export const cardName = 'สมมติ ตัวอย่าง';

/** คำขอกู้ร้านเดียวในความจำ กฎของเซิร์ฟเวอร์ตัวจริงทดสอบใน tests/image/recovery*.test.ts */
export class FakeRecovery {
  readonly id = '00000000-0000-4000-8000-000000000701';
  mine: Mine | null = null;
  notices: RecoveryStatus['notices'] = [];
  detail: OperatorRecoveryDetail | null = null;
  /** PIN ที่ตั้งตอนรับร้าน และรหัสของเบอร์ใหม่ที่ส่งมาด้วย */
  completed: { pin: string; hasProof: boolean } | null = null;
  private newPhone = '+66898765432';
  private readonly smsCode: string;
  /** รหัสที่ส่งแล้วและยังไม่ถูกใช้ ใช้ได้ครั้งเดียวเหมือนเซิร์ฟเวอร์จริง */
  private readonly challenges = new Set<string>();
  private sent = 0;

  constructor(smsCode: string) {
    this.smsCode = smsCode;
  }

  /** เวลานับจากตอนนี้เป็นวัน */
  readonly at = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

  request(change: Partial<Mine> = {}): Mine {
    this.mine = {
      id: this.id,
      newPhoneEnd: phoneEnd(this.newPhone),
      openedAt: this.at(0),
      status: 'review',
      effectiveAt: null,
      code: requestCode,
      canComplete: false,
      expiresAt: this.at(30),
      ...change,
    };
    return this.mine;
  }

  notify(change: Partial<RecoveryStatus['notices'][number]> = {}): void {
    this.notices = [
      {
        id: this.id,
        newPhoneEnd: '0000',
        openedAt: this.at(-1),
        status: 'waiting',
        effectiveAt: this.at(6),
        canObject: true,
        ...change,
      },
    ];
  }

  /** คำขอที่ทีมงานเห็น */
  submit(change: Partial<OperatorRecoveryDetail> = {}): OperatorRecoveryDetail {
    this.detail = {
      id: this.id,
      shop: { id: '00000000-0000-4000-8000-000000000090', name: 'ร้านสมมติ' },
      newPhone: this.newPhone,
      hasDevice: true,
      openedAt: this.at(0),
      status: 'review',
      effectiveAt: null,
      objectedAt: null,
      isChecked: false,
      attemptsLeft: 5,
      device: { label: 'Android Chrome', enrolledAt: this.at(-200), revokedAt: null },
      currentPhone: null,
      absentFrom: null,
      phoneChanges: [],
      linkReason: null,
      evidence: [],
      ...change,
    };
    return this.detail;
  }

  private sendCode(): Reply {
    const challengeId = `00000000-0000-4000-8000-${String(800 + ++this.sent).padStart(12, '0')}`;
    this.challenges.add(challengeId);
    return { json: { challengeId } };
  }

  /** `null` คือรหัสถูก รหัสที่ใช้แล้วใช้ซ้ำไม่ได้ */
  private checkCode({ challengeId, code }: { challengeId: string; code: string }): Reply | null {
    if (!this.challenges.has(challengeId)) {
      return refuse(400, 'otp_expired', 'รหัสนี้ใช้ไม่ได้แล้ว กรุณาขอรหัสใหม่');
    }
    if (code !== this.smsCode) return refuse(400, 'otp_wrong', 'รหัสไม่ถูกต้อง');
    this.challenges.delete(challengeId);
    return null;
  }

  private status(): Reply {
    return { json: { mine: this.mine, notices: this.notices } satisfies RecoveryStatus };
  }

  /** `null` คือไม่ใช่เส้นทางของการกู้ร้าน */
  handle(path: string, body: Body, owner: { method: string } | null): Reply | null {
    if (path.includes(' /v1/operator/recoveries')) return this.handleOperator(path, body);
    if (!path.includes(' /v1/recoveries')) return null;
    if (path === 'POST /v1/recoveries/code') {
      this.newPhone = recoveryPhoneSchema.parse(body).phone;
      return this.sendCode();
    }
    if (path === 'POST /v1/recoveries') {
      const refused = this.checkCode(openRecoverySchema.parse(body));
      if (refused) return refused;
      this.request();
    }
    if (path === 'POST /v1/recoveries/without-device') this.request({ code: null });
    if (path === 'POST /v1/recoveries/cancel') this.mine = null;
    if (path.endsWith('/object')) {
      if (!owner) return refuse(401, 'owner_required', 'กรุณาเข้าใช้ใหม่');
      if (owner.method !== 'otp') return refuse(403, 'otp_required', 'ต้องยืนยันด้วยรหัสทาง SMS');
      this.notify({ status: 'objected', effectiveAt: null, canObject: false });
    }
    if (path === 'POST /v1/recoveries/complete') {
      const { pin, proof } = completeRecoverySchema.parse(body);
      const refused = proof && this.checkCode(proof);
      if (refused) return refused;
      if (this.mine?.status !== 'ready') {
        return refuse(409, 'recovery_not_ready', 'ยังรับร้านคืนไม่ได้');
      }
      const { openedAt } = this.mine;
      this.mine = null;
      this.completed = { pin, hasProof: proof !== undefined };
      return { json: { status: 'ok', openedAt } };
    }
    return this.status();
  }

  private handleOperator(path: string, body: Body): Reply {
    const { detail } = this;
    if (path === 'GET /v1/operator/recoveries') {
      return { json: { recoveries: detail ? [detail] : [] } };
    }
    if (path.endsWith('/approval-code')) return this.sendCode();
    if (!detail) return refuse(409, 'recovery_closed', 'คำขอนี้จบแล้ว');
    if (path.endsWith('/link')) {
      const { shopId, reason, evidence } = linkRecoverySchema.parse(body);
      detail.shop = { id: shopId, name: 'ร้านสมมติ' };
      detail.linkReason = reason;
      detail.evidence = evidence;
    }
    if (path.endsWith('/check')) {
      const { code, name } = checkRecoverySchema.parse(body);
      if (code !== requestCode || name !== cardName) {
        detail.attemptsLeft -= 1;
        return code === requestCode
          ? refuse(409, 'name_mismatch', 'ชื่อบนบัตรไม่ตรงกับชื่อที่ร้านบันทึกไว้')
          : refuse(400, 'recovery_code_wrong', 'เลขคำขอไม่ถูกต้อง');
      }
      detail.isChecked = true;
      if (detail.status === 'review') detail.status = 'checked';
    }
    if (path.endsWith('/approve')) {
      const refused = this.checkCode(openRecoverySchema.parse(body));
      if (refused) return refused;
      detail.status = 'waiting';
      detail.effectiveAt = this.at(detail.hasDevice ? 7 : 14);
    }
    if (path.endsWith('/reject')) {
      rejectRecoverySchema.parse(body);
      this.detail = null;
      return { json: { status: 'ok' } };
    }
    if (path.endsWith('/settle')) {
      const input = settleObjectionSchema.parse(body);
      const refused = this.checkCode(input);
      if (refused) return refused;
      const { result } = input;
      if (result === 'passed') {
        this.detail = null;
        return { json: { status: 'rejected' } };
      }
      detail.status = 'checked';
      return { json: { status: 'continued' } };
    }
    return { json: detail };
  }
}
