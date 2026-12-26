-- บิลเปิดค้างที่หลายเครื่องใช้ร่วมกัน (ADR R3-01) รายการ การยกเลิก และการคิดเงินเพิ่มได้อย่างเดียว

-- เลขล่าสุดของโต๊ะแยกจาก shop_revs การสั่งอาหารจึงไม่ทำให้ทุกเครื่องดึงข้อมูลร้านใหม่
-- ทุกงานของโต๊ะล็อกแถวนี้จนจบ transaction จึงทำทีละงานต่อร้าน
CREATE TABLE pos.ticket_revs (
  shop_id uuid PRIMARY KEY REFERENCES pos.shops (id),
  last_rev bigint NOT NULL
);

CREATE TABLE pos.tickets (
  shop_id uuid NOT NULL, id uuid NOT NULL,
  table_id uuid NOT NULL, table_name text NOT NULL,
  opened_by uuid NOT NULL, opened_at timestamptz NOT NULL,
  -- บิลหลักเมื่อหลายเครื่องเปิดโต๊ะเดียวกัน ชี้ชั้นเดียวเสมอ
  merged_into uuid,
  -- ยังมีรายการที่ไม่ได้จ่าย คิดจากแถวใหม่ทุกครั้งที่โต๊ะเปลี่ยน มีค่าจริงเฉพาะบิลหลัก
  is_open boolean NOT NULL,
  claimed_device_id uuid, claimed_staff_id uuid, claimed_at timestamptz,
  rev bigint NOT NULL,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, table_id) REFERENCES pos.dining_tables (shop_id, id),
  FOREIGN KEY (shop_id, opened_by) REFERENCES pos.staff (shop_id, id),
  FOREIGN KEY (shop_id, merged_into) REFERENCES pos.tickets (shop_id, id),
  FOREIGN KEY (shop_id, claimed_device_id) REFERENCES pos.devices (shop_id, id),
  FOREIGN KEY (shop_id, claimed_staff_id) REFERENCES pos.staff (shop_id, id),
  CHECK (merged_into IS NULL OR (NOT is_open AND merged_into <> id)),
  CHECK (num_nulls(claimed_device_id, claimed_staff_id, claimed_at) IN (0, 3)),
  CHECK (claimed_at IS NULL OR is_open)
);
-- โต๊ะหนึ่งมีบิลหลักที่ยังไม่จ่ายได้บิลเดียว
CREATE UNIQUE INDEX tickets_one_open ON pos.tickets (shop_id, table_id) WHERE is_open;
CREATE INDEX tickets_merged ON pos.tickets (shop_id, merged_into) WHERE merged_into IS NOT NULL;
CREATE INDEX tickets_rev ON pos.tickets (shop_id, rev);

CREATE TABLE pos.ticket_items (
  shop_id uuid NOT NULL, id uuid NOT NULL, ticket_id uuid NOT NULL,
  round_id uuid NOT NULL, position integer NOT NULL,
  device_id uuid NOT NULL, ordered_by uuid NOT NULL, ordered_at timestamptz NOT NULL,
  qty_milli bigint NOT NULL CHECK (qty_milli > 0),
  -- ชื่อ ราคา และตัวเลือกตอนสั่ง
  line jsonb NOT NULL,
  rev bigint NOT NULL,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, ticket_id) REFERENCES pos.tickets (shop_id, id),
  FOREIGN KEY (shop_id, device_id) REFERENCES pos.devices (shop_id, id),
  FOREIGN KEY (shop_id, ordered_by) REFERENCES pos.staff (shop_id, id)
);
CREATE INDEX ticket_items_ticket ON pos.ticket_items (shop_id, ticket_id);

-- item_id ในสองตารางนี้ไม่ผูกกับ ticket_items เพราะรายการจากอีกเครื่องอาจมาทีหลังหรือถูกกัก
CREATE TABLE pos.ticket_cancels (
  shop_id uuid NOT NULL, id uuid NOT NULL, item_id uuid NOT NULL,
  qty_milli bigint NOT NULL CHECK (qty_milli > 0),
  reason text NOT NULL, device_id uuid NOT NULL,
  cancelled_by uuid NOT NULL, cancelled_at timestamptz NOT NULL,
  rev bigint NOT NULL,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, device_id) REFERENCES pos.devices (shop_id, id),
  FOREIGN KEY (shop_id, cancelled_by) REFERENCES pos.staff (shop_id, id)
);
CREATE INDEX ticket_cancels_item ON pos.ticket_cancels (shop_id, item_id);

-- บิลใบไหนคิดเงินรายการไหนไปเท่าไร
CREATE TABLE pos.ticket_settlements (
  shop_id uuid NOT NULL, order_id uuid NOT NULL, item_id uuid NOT NULL,
  qty_milli bigint NOT NULL CHECK (qty_milli > 0),
  rev bigint NOT NULL,
  PRIMARY KEY (shop_id, order_id, item_id),
  FOREIGN KEY (shop_id, order_id) REFERENCES pos.orders (shop_id, id)
);
CREATE INDEX ticket_settlements_item ON pos.ticket_settlements (shop_id, item_id);

-- คำสั่งใน 0001 ทำให้เฉพาะตารางที่มีอยู่ตอนนั้น
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ticket_revs', 'tickets', 'ticket_items', 'ticket_cancels', 'ticket_settlements'] LOOP
    EXECUTE format('ALTER TABLE pos.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON pos.%I TO pos_app
      USING (shop_id = (SELECT pos.current_shop())) WITH CHECK (shop_id = (SELECT pos.current_shop()))', t);
    EXECUTE format('GRANT SELECT, INSERT ON pos.%I TO pos_app', t);
  END LOOP;
END $$;
GRANT UPDATE (last_rev) ON pos.ticket_revs TO pos_app;
GRANT UPDATE (merged_into, is_open, claimed_device_id, claimed_staff_id, claimed_at, rev)
  ON pos.tickets TO pos_app;
-- เลขเปลี่ยนเมื่อรายการมาถึงทีหลัง เครื่องอื่นจึงได้แถวนี้พร้อมรายการ
GRANT UPDATE (rev) ON pos.ticket_cancels, pos.ticket_settlements TO pos_app;

-- false คือรับออเดอร์อย่างเดียว ไม่มีกะและไม่รับเงิน
ALTER TABLE pos.registers ADD COLUMN takes_payment boolean NOT NULL DEFAULT true;
