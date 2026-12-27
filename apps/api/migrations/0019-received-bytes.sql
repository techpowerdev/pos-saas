-- ขนาดของงานที่รับจากเครื่อง ใช้คุมพื้นที่ที่เครื่องหนึ่งใช้ได้ (spec A10)
-- ว่างคืองานที่รับก่อนมีคอลัมน์นี้ ถือเป็น 0
ALTER TABLE pos.sync_ops ADD COLUMN received_bytes integer CHECK (received_bytes >= 0);
ALTER TABLE pos.sync_conflicts ADD COLUMN received_bytes integer CHECK (received_bytes >= 0);
-- รวมขนาดของเครื่องหนึ่งในช่วงเวลาล่าสุดได้โดยไม่ต้องอ่านแถว
CREATE INDEX sync_ops_received ON pos.sync_ops (shop_id, device_id, received_at)
  INCLUDE (received_bytes);
CREATE INDEX sync_conflicts_received ON pos.sync_conflicts (shop_id, device_id, received_at)
  INCLUDE (received_bytes);
