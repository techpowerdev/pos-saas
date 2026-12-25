-- ร้านแจ้งว่าโอนค่าสมาชิกแล้ว ทีมงานเป็นคนตรวจเงินเข้า
CREATE TABLE pos.subscription_notices (
  shop_id uuid NOT NULL REFERENCES pos.shops(id), id uuid NOT NULL,
  plan text NOT NULL CHECK (plan IN ('month','year')),
  amount_satang bigint NOT NULL CHECK (amount_satang > 0),  -- ราคาตอนแจ้ง เปลี่ยนราคาทีหลังไม่มีผล
  payer_name text NOT NULL, transferred_at timestamptz NOT NULL,
  created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz, confirmed_at timestamptz, rejected_at timestamptz,
  reject_reason text, reviewed_by text,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, created_by) REFERENCES pos.staff (shop_id, id),
  CHECK (num_nonnulls(cancelled_at, confirmed_at, rejected_at) <= 1),
  CHECK ((rejected_at IS NULL) = (reject_reason IS NULL)),
  CHECK ((num_nonnulls(confirmed_at, rejected_at) = 0) = (reviewed_by IS NULL))
);
-- หนึ่งร้านมีรายการรอตรวจได้หนึ่งรายการ
CREATE UNIQUE INDEX subscription_notices_open ON pos.subscription_notices (shop_id)
  WHERE num_nonnulls(cancelled_at, confirmed_at, rejected_at) = 0;

ALTER TABLE pos.subscription_payments
  ADD COLUMN note text,
  ADD COLUMN recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- สิทธิ์ก่อนการจ่ายนี้ ใช้คืนค่าเมื่อยกเลิก ว่างคือตอนนั้นร้านยังไม่มีสิทธิ์
  ADD COLUMN previous_plan text,
  ADD COLUMN previous_paid_until date,
  ADD COLUMN voided_at timestamptz,
  ADD COLUMN voided_by text,
  ADD COLUMN void_reason text,
  ADD CHECK (num_nonnulls(voided_at, voided_by, void_reason) IN (0, 3)),
  ADD CHECK ((previous_plan IS NULL) = (previous_paid_until IS NULL)),
  -- ทั้งสองวันนับรวมในช่วง ช่วงหนึ่งวันจึงเริ่มและจบวันเดียวกัน
  DROP CONSTRAINT subscription_payments_check,
  ADD CONSTRAINT subscription_payments_period CHECK (period_to >= period_from);

ALTER TABLE pos.subscription_notices ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON pos.subscription_notices TO pos_app
  USING (shop_id = (SELECT pos.current_shop())) WITH CHECK (shop_id = (SELECT pos.current_shop()));
CREATE POLICY billing ON pos.subscription_notices TO pos_billing USING (true) WITH CHECK (true);

-- ร้านแจ้งและยกเลิกได้ แต่ใส่ผลการตรวจเองไม่ได้
GRANT SELECT ON pos.subscription_notices TO pos_app;
GRANT INSERT (shop_id, id, plan, amount_satang, payer_name, transferred_at, created_by)
  ON pos.subscription_notices TO pos_app;
GRANT UPDATE (cancelled_at) ON pos.subscription_notices TO pos_app;

GRANT SELECT ON pos.subscription_notices TO pos_billing;
GRANT UPDATE (confirmed_at, rejected_at, reject_reason, reviewed_by)
  ON pos.subscription_notices TO pos_billing;
GRANT UPDATE (voided_at, voided_by, void_reason) ON pos.subscription_payments TO pos_billing;
-- ยกเลิกการจ่ายครั้งแรกของร้านที่เดิมยังไม่เริ่มนับ ต้องกลับไปเป็นไม่มีสิทธิ์
GRANT DELETE ON pos.entitlements TO pos_billing;
