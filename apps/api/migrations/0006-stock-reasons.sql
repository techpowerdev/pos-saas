-- แยกของเสียกับใช้เองออกจากการปรับยอดอื่น รายงานจึงไม่ต้องอ่านข้อความ
ALTER TABLE pos.stock_movements
  DROP CONSTRAINT stock_movements_reason_check,
  ADD CONSTRAINT stock_movements_reason_check CHECK (reason IN
    ('opening','receive','sale','refund','adjust','count','transfer','waste','own_use'));
