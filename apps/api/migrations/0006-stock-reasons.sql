-- แยกของเสียกับใช้เองออกจากการปรับยอดอื่น รายงานจึงไม่ต้องอ่านข้อความ
ALTER TABLE pos.stock_movements
  DROP CONSTRAINT stock_movements_reason_check,
  ADD CONSTRAINT stock_movements_reason_check CHECK (reason IN
    ('opening','receive','sale','refund','adjust','count','transfer','waste','own_use'));

-- หาว่ารายการนี้เคยส่งมาแล้วหรือยัง การนับที่ได้เท่าเดิมมีแค่ประวัติ ไม่มีรายการสต๊อก
CREATE INDEX audit_stock_movement ON pos.audit_logs (shop_id, entity_id) WHERE entity = 'stock_movement';
