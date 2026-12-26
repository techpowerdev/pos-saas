-- โต๊ะของร้านที่เปิดใช้โต๊ะ บิลเปิดค้างยังอยู่ในเครื่องขายเท่านั้น (ADR R1-01)
CREATE TABLE pos.dining_tables (
  shop_id uuid NOT NULL, id uuid NOT NULL, branch_id uuid NOT NULL,
  zone text, name text NOT NULL, sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz, rev bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, branch_id) REFERENCES pos.branches (shop_id, id)
);

-- คำสั่งใน 0001 ทำให้เฉพาะตารางที่มีอยู่ตอนนั้น
CREATE TRIGGER bump_rev BEFORE INSERT OR UPDATE ON pos.dining_tables
  FOR EACH ROW EXECUTE FUNCTION pos.bump_rev();
CREATE INDEX dining_tables_rev ON pos.dining_tables (shop_id, rev);
ALTER TABLE pos.dining_tables ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON pos.dining_tables TO pos_app
  USING (shop_id = (SELECT pos.current_shop())) WITH CHECK (shop_id = (SELECT pos.current_shop()));
GRANT SELECT, INSERT, UPDATE ON pos.dining_tables TO pos_app;

-- table_name คือชื่อ ณ เวลาขาย แก้ชื่อโต๊ะภายหลังแล้วบิลเก่าไม่เปลี่ยน
ALTER TABLE pos.orders
  ADD COLUMN table_id uuid,
  ADD COLUMN table_name text,
  ADD CONSTRAINT order_table CHECK ((table_id IS NULL) = (table_name IS NULL)),
  ADD CONSTRAINT orders_table_fkey FOREIGN KEY (shop_id, table_id)
    REFERENCES pos.dining_tables (shop_id, id);
