-- การเปลี่ยนเบอร์เข้าใช้ของเจ้าของ เบอร์เดิมเอากลับได้จนถึง restorable_until (ADR A6-01)
CREATE TABLE auth.phone_changes (
  id               uuid PRIMARY KEY,
  account_id       uuid NOT NULL REFERENCES auth.accounts (id),
  old_phone_e164   text NOT NULL,
  new_phone_e164   text NOT NULL,
  changed_at       timestamptz NOT NULL DEFAULT now(),
  restorable_until timestamptz NOT NULL,
  restored_at      timestamptz,
  CHECK (old_phone_e164 <> new_phone_e164),
  CHECK (restorable_until > changed_at)
);
CREATE INDEX phone_changes_by_account ON auth.phone_changes (account_id, changed_at DESC);
CREATE INDEX phone_changes_by_old_phone ON auth.phone_changes (old_phone_e164)
  WHERE restored_at IS NULL;

-- รหัสใช้ได้เฉพาะเรื่องที่ขอ: เข้าใช้ ยืนยันเบอร์ปัจจุบัน หรือยืนยันเบอร์ใหม่ของบัญชีหนึ่ง
ALTER TABLE auth.otp_challenges
  ADD COLUMN purpose text NOT NULL DEFAULT 'sign_in'
    CHECK (purpose IN ('sign_in', 'current_phone', 'new_phone')),
  ADD COLUMN account_id uuid REFERENCES auth.accounts (id),
  ADD CHECK ((purpose = 'sign_in') = (account_id IS NULL));

-- บัญชีเปล่าที่ถือเบอร์ใหม่อยู่ลบไม่ได้ จึงปิดแล้วเอาเบอร์ออก
ALTER TABLE auth.accounts
  ALTER COLUMN phone_e164 DROP NOT NULL,
  ADD CHECK (phone_e164 IS NOT NULL OR disabled_at IS NOT NULL);

GRANT SELECT, INSERT, UPDATE ON auth.phone_changes TO pos_auth;
