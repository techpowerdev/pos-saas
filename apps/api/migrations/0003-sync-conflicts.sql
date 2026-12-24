-- งานที่รหัสหรือลำดับชนกับงานที่รับไว้แล้ว แต่เนื้อหาต่างกัน
-- แยกจาก sync_quarantine เพราะตารางนั้นเก็บได้รหัสงานละหนึ่งฉบับ
CREATE TABLE pos.sync_conflicts (
  shop_id      uuid NOT NULL,
  id           uuid NOT NULL,
  device_id    uuid NOT NULL,
  op_id        uuid NOT NULL,
  device_seq   bigint NOT NULL,
  op_type      text NOT NULL,
  entity_id    uuid NOT NULL,
  occurred_at  timestamptz NOT NULL,
  payload_hash text NOT NULL,
  payload      jsonb NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz,
  resolution   text,
  PRIMARY KEY (shop_id, id),
  UNIQUE (shop_id, device_id, op_id, payload_hash),  -- ส่งฉบับเดิมซ้ำเก็บครั้งเดียว
  FOREIGN KEY (shop_id, device_id) REFERENCES pos.devices (shop_id, id)
);
ALTER TABLE pos.sync_conflicts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON pos.sync_conflicts TO pos_app
  USING (shop_id = (SELECT pos.current_shop()))
  WITH CHECK (shop_id = (SELECT pos.current_shop()));
GRANT SELECT, INSERT ON pos.sync_conflicts TO pos_app;
GRANT UPDATE (resolved_at, resolution) ON pos.sync_conflicts TO pos_app;

-- ใช้ตอนตรวจงานที่ถูกกักอีกครั้ง
ALTER TABLE pos.sync_quarantine
  ADD COLUMN entity_id   uuid,
  ADD COLUMN occurred_at timestamptz;

-- อัตรานี้มีกำหนดถึง 30 กันยายน 2570 เมื่ออัตราเปลี่ยนให้เพิ่มแถวใหม่
INSERT INTO ref.vat_rates (effective_from, rate_bp, source_url)
VALUES ('2026-10-01', 700, 'https://prd.go.th/main/article/8af09151-c829-41d7-a777-ee31e5c6416e')
ON CONFLICT (effective_from) DO NOTHING;
