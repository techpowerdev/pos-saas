-- ย้ายและรวมโต๊ะ (ADR R4-01) บิลเปลี่ยนโต๊ะได้ แต่รายการอยู่กับบิลเดิมเสมอ
GRANT UPDATE (table_id, table_name) ON pos.tickets TO pos_app;

-- ชื่อโต๊ะที่คนสั่งเห็นตอนสั่ง ไม่มีในรายการที่รับไว้ก่อน R4
ALTER TABLE pos.ticket_items ADD COLUMN table_name text;
