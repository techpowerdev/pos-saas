-- ตรวจงานที่ถูกกักซ้ำแล้วสาเหตุอาจเปลี่ยน ส่วนเนื้อหางานยังแก้ไม่ได้
GRANT UPDATE (error_code, error_detail) ON pos.sync_quarantine TO pos_app;

-- งานที่ยังไม่จบมีน้อย แต่นับทุกครั้งที่เครื่องส่งหรือดึงข้อมูล
CREATE INDEX sync_quarantine_open ON pos.sync_quarantine (shop_id, op_id) WHERE resolved_at IS NULL;
CREATE INDEX sync_conflicts_open ON pos.sync_conflicts (shop_id, device_id) WHERE resolved_at IS NULL;
