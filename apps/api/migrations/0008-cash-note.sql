-- ข้อความที่คนขายพิมพ์เมื่อเลือกเหตุผลอื่น ช่อง reason จึงมีแต่รหัสที่รายงานจัดกลุ่มได้
ALTER TABLE pos.cash_movements ADD COLUMN note text;
