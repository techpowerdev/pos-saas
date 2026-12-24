-- session ของเจ้าของ: otp = ยืนยันด้วยรหัส SMS, pin = ใส่ PIN บนเครื่องที่จับคู่แล้ว
-- ถ้าผูกกับเครื่อง จะใช้ได้เฉพาะคู่กับ token ของเครื่องนั้น
ALTER TABLE auth.sessions
  ADD COLUMN method text NOT NULL DEFAULT 'otp' CHECK (method IN ('otp', 'pin')),
  ADD COLUMN shop_id uuid,
  ADD COLUMN device_id uuid,
  ADD FOREIGN KEY (shop_id, device_id) REFERENCES pos.devices (shop_id, id),
  ADD CHECK ((shop_id IS NULL) = (device_id IS NULL)),
  ADD CHECK (method = 'otp' OR device_id IS NOT NULL);
CREATE INDEX sessions_by_account ON auth.sessions (account_id);

-- จองรหัสร้านก่อนสร้างร้าน ระบบล่มกลางทางหรือกดซ้ำจึงได้ร้านเดิม
CREATE TABLE auth.shop_signups (
  account_id uuid PRIMARY KEY REFERENCES auth.accounts (id),
  shop_id    uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ตัวนับการลองซ้ำ bucket เป็นลายนิ้วมือ ไม่เก็บเบอร์หรือ IP ตรง ๆ
CREATE TABLE auth.rate_limits (
  bucket     bytea PRIMARY KEY,
  hits       integer NOT NULL,
  expires_at timestamptz NOT NULL
);

ALTER TABLE auth.device_enrollments ADD COLUMN created_by uuid;
-- จุดคิดเงินหนึ่งจุดมีรหัสจับคู่ที่ยังไม่ใช้ได้รหัสเดียว
CREATE UNIQUE INDEX device_enrollments_one_open
  ON auth.device_enrollments (shop_id, register_id) WHERE used_at IS NULL;

GRANT SELECT, INSERT ON auth.shop_signups TO pos_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.rate_limits TO pos_auth;
-- ลบได้เฉพาะข้อมูลชั่วคราวที่หมดอายุแล้ว บัญชี session และ token ของเครื่องลบไม่ได้
GRANT DELETE ON auth.otp_challenges, auth.device_enrollments TO pos_auth;
