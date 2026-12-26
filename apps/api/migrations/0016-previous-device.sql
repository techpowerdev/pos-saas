-- เครื่องที่เบราว์เซอร์นี้เคยเป็นก่อนจับคู่ใหม่ ใช้ตัดสินว่าส่งงานค้างแทนเครื่องไหนได้ (ADR E3-01)
-- API เขียนตอนสร้างแถวเท่านั้น ว่างคือเครื่องใหม่ หรือเคยจับคู่กับร้านอื่น
ALTER TABLE pos.devices
  ADD COLUMN previous_device_id uuid,
  ADD FOREIGN KEY (shop_id, previous_device_id) REFERENCES pos.devices (shop_id, id),
  ADD CHECK (previous_device_id <> id);
