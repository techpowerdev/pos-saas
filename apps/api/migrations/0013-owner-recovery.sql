-- ชื่อ-นามสกุลตามบัตรของเจ้าของ แก้ข้อความไม่ได้ ชื่อเก่าจึงยังใช้ตรวจได้ (ADR A7-01)
CREATE TABLE auth.id_card_names (
  id          uuid PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES auth.accounts (id),
  name        text NOT NULL,
  from_signup boolean NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retired_at  timestamptz,                         -- ใช้เทียบไม่ได้อีก เพราะร้านถูกกู้ด้วยชื่ออื่น
  UNIQUE (account_id, id)
);
CREATE INDEX id_card_names_by_account ON auth.id_card_names (account_id, recorded_at);

-- คำขอกู้ร้านเมื่อเบอร์เจ้าของใช้ไม่ได้แล้ว สถานะคิดจากเวลาในแถว
CREATE TABLE auth.owner_recoveries (
  id              uuid PRIMARY KEY,
  account_id      uuid REFERENCES auth.accounts (id),  -- ว่างจนกว่าทีมงานจะผูกร้าน เมื่อเครื่องหายด้วย
  shop_id         uuid REFERENCES pos.shops (id),
  device_id       uuid,                                -- ว่างคือเครื่องหาย
  new_phone_e164  text,                                -- คำขอที่ไม่สำเร็จลบเบอร์หลัง 90 วัน
  opened_at       timestamptz NOT NULL DEFAULT now(),
  linked_by       text, link_reason text, evidence text[],
  attempts        integer NOT NULL DEFAULT 0,
  checked_at      timestamptz, checked_by text, name_id uuid,
  approved_at     timestamptz, approved_by text, effective_at timestamptz,
  objected_at     timestamptz,
  settled_at      timestamptz, settled_by text, settle_result text, settle_reason text,
  closed_at       timestamptz, closed_by text, close_reason text,
  outcome         text CHECK (outcome IN ('completed', 'cancelled', 'rejected', 'replaced')),
  FOREIGN KEY (shop_id, device_id) REFERENCES pos.devices (shop_id, id),
  FOREIGN KEY (account_id, name_id) REFERENCES auth.id_card_names (account_id, id),
  CHECK ((account_id IS NULL) = (shop_id IS NULL)),
  CHECK (device_id IS NULL OR shop_id IS NOT NULL),
  CHECK ((device_id IS NULL AND shop_id IS NOT NULL) = (linked_by IS NOT NULL)),
  CHECK (num_nonnulls(linked_by, link_reason, evidence) IN (0, 3)),
  CHECK (num_nonnulls(checked_at, checked_by, name_id) IN (0, 3)),
  CHECK (num_nonnulls(approved_at, approved_by, effective_at) IN (0, 3)),
  CHECK (approved_at IS NULL OR checked_at IS NOT NULL),
  CHECK (settled_at IS NULL OR objected_at IS NOT NULL),
  CHECK ((closed_at IS NULL) = (outcome IS NULL)),
  CHECK (outcome IS DISTINCT FROM 'completed' OR approved_at IS NOT NULL)
);
CREATE INDEX owner_recoveries_open ON auth.owner_recoveries (opened_at) WHERE closed_at IS NULL;
CREATE INDEX owner_recoveries_by_account ON auth.owner_recoveries (account_id, opened_at DESC);
CREATE INDEX owner_recoveries_by_device ON auth.owner_recoveries (device_id, opened_at DESC);
CREATE INDEX owner_recoveries_by_phone ON auth.owner_recoveries (new_phone_e164, opened_at DESC);

ALTER TABLE auth.otp_challenges
  DROP CONSTRAINT otp_challenges_purpose_check,
  ADD CONSTRAINT otp_challenges_purpose_check CHECK (purpose IN
    ('sign_in', 'current_phone', 'new_phone', 'recovery_phone', 'operator_approval'));

-- เบอร์เดิมเอากลับไม่ได้อีก เพราะร้านถูกกู้ไปแล้ว
ALTER TABLE auth.phone_changes ADD COLUMN closed_at timestamptz;

GRANT SELECT, INSERT ON auth.id_card_names TO pos_auth;
GRANT UPDATE (retired_at) ON auth.id_card_names TO pos_auth;
GRANT SELECT, INSERT, UPDATE ON auth.owner_recoveries TO pos_auth;
