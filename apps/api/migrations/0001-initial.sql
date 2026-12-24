-- ข้อตกลงร่วม
--   เงิน        bigint หน่วยสตางค์ (*_satang)      ห้ามใช้ float
--   จำนวน       bigint หน่วย 1/1000 (*_milli)       1.250 กก. = 1250
--   อัตรา       integer หน่วย 1/10000 (*_bp)         7% = 700
--   รหัส        uuid (UUIDv7) ผู้สร้างรายการกำหนดก่อนบันทึก
--   เวลา        timestamptz ส่วน business_date คือวันขายตามเวลาของร้าน
--   ทุกตารางใน schema pos มี shop_id เป็นคอลัมน์แรกของ primary key และ
--   foreign key ระหว่างกันพก shop_id ไปด้วย จึงอ้างข้ามร้านไม่ได้
-- บทบาทสร้างไว้ก่อนแล้วด้วย scripts/db/roles.sql

CREATE SCHEMA auth;   -- ข้อมูลที่ต้องอ่านก่อนรู้ว่าเป็นร้านไหน
CREATE SCHEMA ref;    -- ข้อมูลกลางของทั้งระบบ
CREATE SCHEMA pos;    -- ข้อมูลของร้าน (ทุกตารางเปิด RLS)

CREATE FUNCTION pos.current_shop() RETURNS uuid
LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.shop_id', true), '')::uuid $$;

-- ---------------------------------------------------------------- ref
CREATE TABLE ref.vat_rates (
  effective_from date PRIMARY KEY,
  rate_bp        integer NOT NULL CHECK (rate_bp BETWEEN 0 AND 3000),
  source_url     text
);

-- ---------------------------------------------------------------- pos: ร้านและเครื่อง
CREATE TABLE pos.shops (
  id            uuid PRIMARY KEY,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  business_type text NOT NULL CHECK (business_type IN ('retail','cafe','service','restaurant','other')),
  modules       jsonb NOT NULL DEFAULT '{}',   -- เปิด/ปิดส่วนของระบบ เช่น {"queue":true,"tables":false}
  settings      jsonb NOT NULL DEFAULT '{}',   -- เพดานส่วนลด, พร้อมเพย์, ข้อความท้ายใบเสร็จ
  timezone      text NOT NULL DEFAULT 'Asia/Bangkok',
  day_cutover   time NOT NULL DEFAULT '00:00', -- ร้านที่ปิดหลังเที่ยงคืนตั้งเวลาตัดวันได้
  created_at    timestamptz NOT NULL DEFAULT now(),
  archived_at   timestamptz,
  rev           bigint NOT NULL DEFAULT 0
);

-- ตัวนับการเปลี่ยนแปลงข้อมูลตั้งต้นของแต่ละร้าน ใช้เป็น cursor ตอนเครื่องดึงข้อมูล
CREATE TABLE pos.shop_revs (
  shop_id  uuid PRIMARY KEY REFERENCES pos.shops(id),
  last_rev bigint NOT NULL DEFAULT 0
);

-- สถานะ VAT มีวันที่เริ่มใช้ เพิ่มแถวใหม่เท่านั้น ไม่แก้แถวเก่า
-- ถ้าวันเริ่มใช้ตรงกัน ให้ใช้แถวที่ created_at ล่าสุด จึงแก้คำที่กรอกผิดได้ในวันเดียวกัน
CREATE TABLE pos.shop_tax_profiles (
  shop_id        uuid NOT NULL REFERENCES pos.shops(id),
  id             uuid NOT NULL,
  effective_from date NOT NULL,
  vat_registered boolean NOT NULL,
  legal_name     text,
  tax_id         text CHECK (tax_id ~ '^[0-9]{13}$'),
  address        text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  rev            bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id),
  CHECK (NOT vat_registered OR (legal_name IS NOT NULL AND tax_id IS NOT NULL AND address IS NOT NULL))
);

CREATE TABLE pos.branches (
  shop_id     uuid NOT NULL REFERENCES pos.shops(id),
  id          uuid NOT NULL,
  name        text NOT NULL,
  tax_branch_code text NOT NULL DEFAULT '00000' CHECK (tax_branch_code ~ '^[0-9]{5}$'),
  address     text,
  archived_at timestamptz,
  rev         bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id)
);

-- register = จุดคิดเงินในทางบัญชีและภาษี, device = เบราว์เซอร์ที่ติดตั้งแอปหนึ่งครั้ง
-- เปลี่ยนมือถือได้โดยจุดคิดเงินเดิมไม่หาย
CREATE TABLE pos.registers (
  shop_id     uuid NOT NULL,
  id          uuid NOT NULL,
  branch_id   uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^[0-9]{2}$'),
  name        text NOT NULL,
  tax_mode    text NOT NULL DEFAULT 'receipt_only'
              CHECK (tax_mode IN ('receipt_only','abbreviated','abbreviated_and_full')),
  rd_machine_code  text,        -- รหัสเครื่องที่สรรพากรอนุมัติ
  rd_approved_from date,
  archived_at timestamptz,
  rev         bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id),
  UNIQUE (shop_id, branch_id, code),
  FOREIGN KEY (shop_id, branch_id) REFERENCES pos.branches (shop_id, id),
  -- ยังไม่มีรหัสอนุมัติ = เปิดโหมดใบกำกับภาษีไม่ได้
  CHECK (tax_mode = 'receipt_only' OR (rd_machine_code IS NOT NULL AND rd_approved_from IS NOT NULL))
);

CREATE TABLE pos.devices (
  shop_id      uuid NOT NULL,
  id           uuid NOT NULL,
  register_id  uuid NOT NULL,
  label        text NOT NULL,
  platform     text,
  app_version  text,
  last_seen_at timestamptz,
  pending_ops  integer NOT NULL DEFAULT 0,     -- จำนวนที่เครื่องรายงานว่ายังไม่ได้ส่ง
  enrolled_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, register_id) REFERENCES pos.registers (shop_id, id)
);
-- จุดคิดเงินหนึ่งจุดมีเครื่องที่ใช้งานอยู่ได้เครื่องเดียว
CREATE UNIQUE INDEX devices_one_active ON pos.devices (shop_id, register_id) WHERE revoked_at IS NULL;

CREATE TABLE pos.staff (
  shop_id     uuid NOT NULL REFERENCES pos.shops(id),
  id          uuid NOT NULL,
  account_id  uuid,                             -- มีเฉพาะคนที่ล็อกอินหลังร้านได้
  name        text NOT NULL,
  role        text NOT NULL CHECK (role IN ('owner','cashier')),
  pin_hash    text NOT NULL,
  archived_at timestamptz,
  rev         bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id)
);

-- ชุดเลขที่เอกสาร ผูกกับการติดตั้งหนึ่งครั้ง ติดตั้งใหม่ได้ชุดใหม่ จึงไม่มีทางออกเลขซ้ำ
CREATE TABLE pos.doc_series (
  shop_id     uuid NOT NULL,
  id          uuid NOT NULL,
  register_id uuid NOT NULL,
  device_id   uuid NOT NULL,
  doc_type    text NOT NULL CHECK (doc_type IN ('receipt','tax_abbreviated','tax_full','refund_slip','credit_note')),
  prefix      text NOT NULL,                    -- เช่น A01B = ใบอย่างย่อ จุด 01 การติดตั้งครั้งที่ 2
                                                -- ตัวแรก: R ใบเสร็จ, A ใบอย่างย่อ, F ใบเต็มรูป, V ใบคืนเงิน, C ใบลดหนี้
  opened_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, id),
  UNIQUE (shop_id, prefix),
  UNIQUE (shop_id, device_id, doc_type),
  UNIQUE (shop_id, id, doc_type),                -- ให้เอกสารอ้างชุดเลขพร้อมชนิด
  FOREIGN KEY (shop_id, register_id) REFERENCES pos.registers (shop_id, id),
  FOREIGN KEY (shop_id, device_id)   REFERENCES pos.devices (shop_id, id)
);

-- ---------------------------------------------------------------- pos: สินค้า
CREATE TABLE pos.categories (
  shop_id uuid NOT NULL REFERENCES pos.shops(id), id uuid NOT NULL,
  name text NOT NULL, color text, sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz, rev bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id)
);

CREATE TABLE pos.products (
  shop_id      uuid NOT NULL REFERENCES pos.shops(id),
  id           uuid NOT NULL,
  category_id  uuid,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  sku          text,
  price_satang bigint NOT NULL CHECK (price_satang >= 0),
  sell_by      text NOT NULL DEFAULT 'piece' CHECK (sell_by IN ('piece','weight')),
  unit_name    text NOT NULL DEFAULT 'ชิ้น',
  tax_category text NOT NULL DEFAULT 'vat' CHECK (tax_category IN ('vat','exempt')),
  track_stock  boolean NOT NULL DEFAULT false,
  low_stock_milli bigint,
  is_available boolean NOT NULL DEFAULT true,   -- ของหมดชั่วคราว
  image_key    text,
  sort_order   integer NOT NULL DEFAULT 0,
  archived_at  timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  rev          bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, category_id) REFERENCES pos.categories (shop_id, id)
);
CREATE UNIQUE INDEX products_sku ON pos.products (shop_id, sku) WHERE sku IS NOT NULL AND archived_at IS NULL;

CREATE TABLE pos.product_barcodes (
  shop_id uuid NOT NULL, id uuid NOT NULL, product_id uuid NOT NULL,
  barcode text NOT NULL, archived_at timestamptz, rev bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, product_id) REFERENCES pos.products (shop_id, id)
);
CREATE UNIQUE INDEX barcodes_active ON pos.product_barcodes (shop_id, barcode) WHERE archived_at IS NULL;

-- ต้นทุนแยกตาราง เพื่อไม่ให้ติดไปกับข้อมูลที่ส่งลงเครื่องคนขาย
CREATE TABLE pos.product_costs (
  shop_id uuid NOT NULL, product_id uuid NOT NULL,
  effective_from timestamptz NOT NULL,
  cost_satang bigint NOT NULL CHECK (cost_satang >= 0),
  PRIMARY KEY (shop_id, product_id, effective_from),
  FOREIGN KEY (shop_id, product_id) REFERENCES pos.products (shop_id, id)
);

CREATE TABLE pos.modifier_groups (
  shop_id uuid NOT NULL REFERENCES pos.shops(id), id uuid NOT NULL,
  name text NOT NULL,
  min_select integer NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select integer NOT NULL DEFAULT 1,
  sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz, rev bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id),
  CHECK (max_select >= greatest(min_select, 1))
);
CREATE TABLE pos.modifiers (
  shop_id uuid NOT NULL, id uuid NOT NULL, group_id uuid NOT NULL,
  name text NOT NULL, price_satang bigint NOT NULL DEFAULT 0 CHECK (price_satang >= 0),
  is_available boolean NOT NULL DEFAULT true, sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz, rev bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, group_id) REFERENCES pos.modifier_groups (shop_id, id)
);
CREATE TABLE pos.product_modifier_groups (
  shop_id uuid NOT NULL, product_id uuid NOT NULL, group_id uuid NOT NULL,
  sort_order integer NOT NULL DEFAULT 0, archived_at timestamptz, rev bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, product_id, group_id),
  FOREIGN KEY (shop_id, product_id) REFERENCES pos.products (shop_id, id),
  FOREIGN KEY (shop_id, group_id)   REFERENCES pos.modifier_groups (shop_id, id)
);

-- ---------------------------------------------------------------- pos: กะ (เพิ่มอย่างเดียว)
CREATE TABLE pos.shifts (
  shop_id uuid NOT NULL, id uuid NOT NULL, register_id uuid NOT NULL, device_id uuid NOT NULL,
  opened_by uuid NOT NULL, opened_at timestamptz NOT NULL,
  opening_float_satang bigint NOT NULL CHECK (opening_float_satang >= 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, register_id) REFERENCES pos.registers (shop_id, id),
  FOREIGN KEY (shop_id, device_id)   REFERENCES pos.devices (shop_id, id),
  FOREIGN KEY (shop_id, opened_by)   REFERENCES pos.staff (shop_id, id)
);
CREATE TABLE pos.shift_closings (
  shop_id uuid NOT NULL, shift_id uuid NOT NULL, closed_by uuid NOT NULL, closed_at timestamptz NOT NULL,
  counted_satang  bigint NOT NULL CHECK (counted_satang >= 0),
  expected_satang bigint NOT NULL,
  difference_satang bigint GENERATED ALWAYS AS (counted_satang - expected_satang) STORED,
  note text, received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, shift_id),
  FOREIGN KEY (shop_id, shift_id)  REFERENCES pos.shifts (shop_id, id),
  FOREIGN KEY (shop_id, closed_by) REFERENCES pos.staff (shop_id, id)
);
CREATE TABLE pos.cash_movements (               -- นำเงินเข้า/ออก และเปิดลิ้นชักโดยไม่ขาย
  shop_id uuid NOT NULL, id uuid NOT NULL, shift_id uuid NOT NULL, staff_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pay_in','pay_out','no_sale')),
  amount_satang bigint NOT NULL CHECK (amount_satang >= 0),
  reason text NOT NULL, occurred_at timestamptz NOT NULL,
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, shift_id) REFERENCES pos.shifts (shop_id, id),
  FOREIGN KEY (shop_id, staff_id) REFERENCES pos.staff (shop_id, id)
);

-- ---------------------------------------------------------------- pos: บิลที่ปิดแล้ว (เพิ่มอย่างเดียว)
CREATE TABLE pos.orders (
  shop_id uuid NOT NULL, id uuid NOT NULL,
  branch_id uuid NOT NULL, register_id uuid NOT NULL, device_id uuid NOT NULL,
  shift_id uuid NOT NULL, staff_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('counter','dine_in','takeaway','delivery')),
  queue_no text,
  sold_at timestamptz NOT NULL,                 -- เวลาจากเครื่อง
  business_date date NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  items_satang          bigint NOT NULL CHECK (items_satang >= 0),   -- หลังส่วนลดรายการ
  bill_discount_satang  bigint NOT NULL DEFAULT 0 CHECK (bill_discount_satang >= 0),
  service_charge_bp     integer NOT NULL DEFAULT 0 CHECK (service_charge_bp BETWEEN 0 AND 3000),
  service_charge_satang bigint NOT NULL DEFAULT 0 CHECK (service_charge_satang >= 0),
  total_satang          bigint NOT NULL CHECK (total_satang >= 0),
  vat_rate_bp           integer CHECK (vat_rate_bp BETWEEN 0 AND 3000),  -- NULL = ขายขณะร้านยังไม่จด VAT
  vatable_gross_satang  bigint NOT NULL DEFAULT 0,  -- ส่วนที่มี VAT (รวม VAT แล้ว)
  exempt_satang         bigint NOT NULL DEFAULT 0,
  vat_satang            bigint NOT NULL DEFAULT 0,
  discount_approved_by  uuid,
  note text,
  line_count   integer NOT NULL CHECK (line_count > 0),  -- กันการเพิ่มรายการหลังปิดบิล แม้ราคา 0 บาท
  calc_version integer NOT NULL,                -- รุ่นของสูตรคำนวณที่เครื่องใช้
  payload_hash text NOT NULL,                   -- รหัสเดิมแต่เนื้อหาต่าง = แจ้งเตือน
  PRIMARY KEY (shop_id, id),
  FOREIGN KEY (shop_id, branch_id)   REFERENCES pos.branches (shop_id, id),
  FOREIGN KEY (shop_id, register_id) REFERENCES pos.registers (shop_id, id),
  FOREIGN KEY (shop_id, device_id)   REFERENCES pos.devices (shop_id, id),
  FOREIGN KEY (shop_id, shift_id)    REFERENCES pos.shifts (shop_id, id),
  FOREIGN KEY (shop_id, staff_id)    REFERENCES pos.staff (shop_id, id),
  CONSTRAINT order_total CHECK (total_satang = items_satang - bill_discount_satang + service_charge_satang),
  CONSTRAINT order_vat CHECK (
    CASE WHEN vat_rate_bp IS NULL
      THEN vatable_gross_satang = 0 AND exempt_satang = 0 AND vat_satang = 0
      ELSE vatable_gross_satang >= 0 AND exempt_satang >= 0
       AND vatable_gross_satang + exempt_satang = total_satang
       -- ปัดครึ่งขึ้นที่ระดับบิล: gross * rate / (100% + rate)
       AND vat_satang = (2 * vatable_gross_satang * vat_rate_bp + 10000 + vat_rate_bp)
                        / (2 * (10000 + vat_rate_bp))
    END)
);
CREATE INDEX orders_by_day   ON pos.orders (shop_id, business_date, sold_at);
CREATE INDEX orders_by_shift ON pos.orders (shop_id, shift_id);

CREATE TABLE pos.order_items (
  shop_id uuid NOT NULL, order_id uuid NOT NULL, line_no integer NOT NULL CHECK (line_no > 0),
  product_id uuid NOT NULL,
  -- สำเนาข้อมูล ณ เวลาขาย แก้สินค้าภายหลังแล้วบิลเก่าไม่เปลี่ยน
  name text NOT NULL, sell_by text NOT NULL, unit_name text NOT NULL,
  modifiers jsonb NOT NULL DEFAULT '[]',
  unit_price_satang bigint NOT NULL CHECK (unit_price_satang >= 0),
  modifiers_satang  bigint NOT NULL DEFAULT 0 CHECK (modifiers_satang >= 0),
  qty_milli         bigint NOT NULL CHECK (qty_milli > 0),
  gross_satang      bigint NOT NULL,
  line_discount_satang  bigint NOT NULL DEFAULT 0 CHECK (line_discount_satang >= 0),
  bill_discount_satang  bigint NOT NULL DEFAULT 0 CHECK (bill_discount_satang >= 0),  -- ส่วนลดท้ายบิลที่เฉลี่ยมา
  service_charge_satang bigint NOT NULL DEFAULT 0 CHECK (service_charge_satang >= 0),
  net_satang        bigint NOT NULL CHECK (net_satang >= 0),
  tax_category text NOT NULL CHECK (tax_category IN ('vat','exempt')),
  track_stock  boolean NOT NULL,
  unit_cost_satang bigint,                      -- เซิร์ฟเวอร์เติม เครื่องคนขายไม่เห็น
  PRIMARY KEY (shop_id, order_id, line_no),
  FOREIGN KEY (shop_id, order_id)       REFERENCES pos.orders (shop_id, id),
  FOREIGN KEY (shop_id, product_id)     REFERENCES pos.products (shop_id, id),
  CONSTRAINT line_gross CHECK (gross_satang = ((unit_price_satang + modifiers_satang) * qty_milli + 500) / 1000),
  CONSTRAINT line_net CHECK (net_satang = gross_satang - line_discount_satang - bill_discount_satang + service_charge_satang)
);

CREATE TABLE pos.payments (
  shop_id uuid NOT NULL, order_id uuid NOT NULL, seq integer NOT NULL CHECK (seq > 0),
  method text NOT NULL CHECK (method IN ('cash','promptpay','transfer','card')),
  amount_satang   bigint NOT NULL CHECK (amount_satang > 0),
  tendered_satang bigint,                       -- เงินที่ลูกค้ายื่น (เฉพาะเงินสด)
  change_satang   bigint GENERATED ALWAYS AS (tendered_satang - amount_satang) STORED,
  confirmed_by text NOT NULL CHECK (confirmed_by IN ('staff','bank')),
  external_ref text, paid_at timestamptz NOT NULL,
  PRIMARY KEY (shop_id, order_id, seq),
  FOREIGN KEY (shop_id, order_id) REFERENCES pos.orders (shop_id, id),
  CHECK ((method = 'cash') = (tendered_satang IS NOT NULL)),
  CHECK (tendered_satang IS NULL OR tendered_satang >= amount_satang)
);

CREATE TABLE pos.refunds (
  shop_id uuid NOT NULL, id uuid NOT NULL, order_id uuid NOT NULL,
  register_id uuid NOT NULL, device_id uuid NOT NULL, shift_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('void','refund')),   -- void = ยกเลิกทั้งบิล
  reason text NOT NULL CHECK (length(reason) > 0),
  staff_id uuid NOT NULL, approved_by uuid NOT NULL,
  refunded_at timestamptz NOT NULL, business_date date NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  line_count integer NOT NULL CHECK (line_count > 0),
  total_satang bigint NOT NULL CHECK (total_satang >= 0),
  vatable_gross_satang bigint NOT NULL DEFAULT 0 CHECK (vatable_gross_satang >= 0),
  exempt_satang        bigint NOT NULL DEFAULT 0 CHECK (exempt_satang >= 0),
  vat_satang           bigint NOT NULL DEFAULT 0 CHECK (vat_satang >= 0),
  method text NOT NULL CHECK (method IN ('cash','promptpay','transfer','card')),
  payload_hash text NOT NULL,
  PRIMARY KEY (shop_id, id),
  UNIQUE (shop_id, id, order_id),               -- ให้รายการคืนและเอกสารอ้างใบคืนพร้อมบิล
  FOREIGN KEY (shop_id, order_id)    REFERENCES pos.orders (shop_id, id),
  FOREIGN KEY (shop_id, register_id) REFERENCES pos.registers (shop_id, id),
  FOREIGN KEY (shop_id, device_id)   REFERENCES pos.devices (shop_id, id),
  FOREIGN KEY (shop_id, shift_id)    REFERENCES pos.shifts (shop_id, id),
  FOREIGN KEY (shop_id, staff_id)    REFERENCES pos.staff (shop_id, id),
  FOREIGN KEY (shop_id, approved_by) REFERENCES pos.staff (shop_id, id)
);
CREATE INDEX refunds_by_order ON pos.refunds (shop_id, order_id);
CREATE INDEX refunds_by_day   ON pos.refunds (shop_id, business_date);
CREATE TABLE pos.refund_items (
  shop_id uuid NOT NULL, refund_id uuid NOT NULL, order_id uuid NOT NULL, line_no integer NOT NULL,
  qty_milli bigint NOT NULL CHECK (qty_milli > 0), net_satang bigint NOT NULL CHECK (net_satang >= 0),
  restock boolean NOT NULL,
  PRIMARY KEY (shop_id, refund_id, line_no),
  FOREIGN KEY (shop_id, refund_id, order_id) REFERENCES pos.refunds (shop_id, id, order_id),
  FOREIGN KEY (shop_id, order_id, line_no) REFERENCES pos.order_items (shop_id, order_id, line_no)
);
CREATE INDEX refund_items_line ON pos.refund_items (shop_id, order_id, line_no);

-- เอกสารที่ออกให้ลูกค้า แยกจากบิล เพราะบิลหนึ่งใบมีได้ทั้งใบอย่างย่อและใบเต็มรูปที่ออกแทน
CREATE TABLE pos.documents (
  shop_id uuid NOT NULL, id uuid NOT NULL,
  series_id uuid NOT NULL, doc_no bigint NOT NULL CHECK (doc_no > 0),
  doc_type text NOT NULL CHECK (doc_type IN ('receipt','tax_abbreviated','tax_full','refund_slip','credit_note')),
  order_id uuid NOT NULL, refund_id uuid,
  replaces_id uuid,                             -- ใบเต็มรูปที่ออกแทนใบอย่างย่อ
  tax_profile_id uuid NOT NULL,                 -- ชื่อ ที่อยู่ เลขภาษีของผู้ขาย ณ ตอนนั้น
  rd_machine_code text,
  buyer jsonb,                                  -- เฉพาะใบเต็มรูป/ใบลดหนี้
  issued_at timestamptz NOT NULL, business_date date NOT NULL,
  PRIMARY KEY (shop_id, id),
  UNIQUE (shop_id, series_id, doc_no),
  UNIQUE (shop_id, id, order_id),
  UNIQUE (shop_id, replaces_id),                -- ใบหนึ่งถูกออกแทนได้ครั้งเดียว
  UNIQUE (shop_id, refund_id, doc_type),        -- ใบคืนเงินหนึ่งครั้งมีเอกสารแต่ละชนิดได้ใบเดียว
  -- ชุดเลขต้องเป็นชนิดเดียวกัน ส่วนใบคืนเงินและใบที่ถูกแทนต้องเป็นของบิลเดียวกัน
  FOREIGN KEY (shop_id, series_id, doc_type)   REFERENCES pos.doc_series (shop_id, id, doc_type),
  FOREIGN KEY (shop_id, order_id)       REFERENCES pos.orders (shop_id, id),
  FOREIGN KEY (shop_id, refund_id, order_id)   REFERENCES pos.refunds (shop_id, id, order_id),
  FOREIGN KEY (shop_id, replaces_id, order_id) REFERENCES pos.documents (shop_id, id, order_id),
  FOREIGN KEY (shop_id, tax_profile_id) REFERENCES pos.shop_tax_profiles (shop_id, id),
  CHECK (doc_type NOT IN ('tax_abbreviated','tax_full') OR rd_machine_code IS NOT NULL),
  CHECK (doc_type <> 'tax_full' OR buyer IS NOT NULL),
  CHECK ((doc_type IN ('refund_slip','credit_note')) = (refund_id IS NOT NULL)),
  CHECK (replaces_id IS NULL OR doc_type = 'tax_full')
);
-- บิลหนึ่งใบออกใบเสร็จหรือใบอย่างย่อได้ใบเดียว พิมพ์ซ้ำใช้เลขเดิม
CREATE UNIQUE INDEX documents_one_per_sale ON pos.documents (shop_id, order_id) WHERE doc_type IN ('receipt','tax_abbreviated');
CREATE INDEX documents_by_order ON pos.documents (shop_id, order_id);
CREATE INDEX documents_by_day   ON pos.documents (shop_id, business_date, doc_type);

CREATE TABLE pos.day_closings (                 -- สรุปยอดประจำวันต่อจุดคิดเงิน
  shop_id uuid NOT NULL, register_id uuid NOT NULL, business_date date NOT NULL, seq integer NOT NULL DEFAULT 1,
  device_id uuid NOT NULL, closed_by uuid NOT NULL, closed_at timestamptz NOT NULL,
  totals jsonb NOT NULL,                        -- เลขแรก-เลขสุดท้ายต่อชุดเอกสาร, จำนวนบิล, ยอดขาย, ยอดคืน, VAT, ยกเว้น
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, register_id, business_date, seq),
  FOREIGN KEY (shop_id, register_id) REFERENCES pos.registers (shop_id, id),
  FOREIGN KEY (shop_id, device_id)   REFERENCES pos.devices (shop_id, id),
  FOREIGN KEY (shop_id, closed_by)   REFERENCES pos.staff (shop_id, id)
);

-- ---------------------------------------------------------------- pos: สต๊อก (เพิ่มอย่างเดียว)
CREATE TABLE pos.stock_movements (
  shop_id uuid NOT NULL, id uuid NOT NULL, branch_id uuid NOT NULL, product_id uuid NOT NULL,
  delta_milli bigint NOT NULL CHECK (delta_milli <> 0),
  reason text NOT NULL CHECK (reason IN ('opening','receive','sale','refund','adjust','count','transfer')),
  source_id uuid NOT NULL, source_line integer NOT NULL DEFAULT 0,  -- บิล/ใบคืน/ใบรับ ที่ทำให้เกิดรายการ
  unit_cost_satang bigint, note text, staff_id uuid,
  occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, id),
  UNIQUE (shop_id, source_id, source_line, reason),                 -- ต้นเหตุเดิมตัดสต๊อกได้ครั้งเดียว
  FOREIGN KEY (shop_id, branch_id)  REFERENCES pos.branches (shop_id, id),
  FOREIGN KEY (shop_id, product_id) REFERENCES pos.products (shop_id, id),
  CHECK (reason NOT IN ('adjust','count') OR (note IS NOT NULL AND staff_id IS NOT NULL))
);
CREATE INDEX stock_history ON pos.stock_movements (shop_id, product_id, occurred_at DESC);
CREATE TABLE pos.stock_balances (               -- ยอดคงเหลือ คำนวณจาก stock_movements โดย trigger เท่านั้น
  shop_id uuid NOT NULL, branch_id uuid NOT NULL, product_id uuid NOT NULL,
  on_hand_milli bigint NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, branch_id, product_id),
  FOREIGN KEY (shop_id, product_id) REFERENCES pos.products (shop_id, id)
);

-- ---------------------------------------------------------------- pos: ซิงก์ ประวัติ ค่าสมาชิก
CREATE TABLE pos.sync_ops (                     -- ทุกงานที่รับจากเครื่องแล้ว ใช้กันงานซ้ำ
  shop_id uuid NOT NULL, op_id uuid NOT NULL, device_id uuid NOT NULL, device_seq bigint NOT NULL,
  op_type text NOT NULL, payload_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('applied','quarantined')),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, op_id),
  UNIQUE (shop_id, device_id, device_seq),
  FOREIGN KEY (shop_id, device_id) REFERENCES pos.devices (shop_id, id)
);
CREATE TABLE pos.sync_quarantine (              -- งานที่ตรวจไม่ผ่าน เก็บเนื้อหาเต็มไว้แก้และรับซ้ำ
  shop_id uuid NOT NULL, op_id uuid NOT NULL, payload jsonb NOT NULL,
  error_code text NOT NULL, error_detail text,
  resolved_at timestamptz, resolution text,
  PRIMARY KEY (shop_id, op_id),
  FOREIGN KEY (shop_id, op_id) REFERENCES pos.sync_ops (shop_id, op_id)
);
CREATE TABLE pos.audit_logs (
  shop_id uuid NOT NULL REFERENCES pos.shops(id), id uuid NOT NULL,
  actor_staff_id uuid, approved_by uuid, device_id uuid,
  action text NOT NULL, entity text NOT NULL, entity_id uuid,
  before jsonb, after jsonb,
  occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, id)
);
CREATE INDEX audit_recent ON pos.audit_logs (shop_id, occurred_at DESC);

CREATE TABLE pos.subscription_payments (
  shop_id uuid NOT NULL REFERENCES pos.shops(id), id uuid NOT NULL,
  plan text NOT NULL, amount_satang bigint NOT NULL CHECK (amount_satang >= 0),
  period_from date NOT NULL, period_to date NOT NULL,
  method text NOT NULL, reference text, recorded_by text NOT NULL, paid_at timestamptz NOT NULL,
  PRIMARY KEY (shop_id, id), CHECK (period_to > period_from)
);
CREATE TABLE pos.entitlements (
  shop_id uuid PRIMARY KEY REFERENCES pos.shops(id),
  plan text NOT NULL, paid_until date NOT NULL,
  grace_days integer NOT NULL DEFAULT 7,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- auth (ไม่มี RLS เข้าถึงได้เฉพาะ pos_auth)
CREATE TABLE auth.accounts (
  id uuid PRIMARY KEY, phone_e164 text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), disabled_at timestamptz
);
CREATE TABLE auth.memberships (
  account_id uuid NOT NULL REFERENCES auth.accounts(id), shop_id uuid NOT NULL REFERENCES pos.shops(id),
  staff_id uuid NOT NULL, PRIMARY KEY (account_id, shop_id),
  FOREIGN KEY (shop_id, staff_id) REFERENCES pos.staff (shop_id, id)
);
CREATE TABLE auth.otp_challenges (
  id uuid PRIMARY KEY, phone_e164 text NOT NULL, code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0, ip inet, expires_at timestamptz NOT NULL, used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_recent ON auth.otp_challenges (phone_e164, created_at DESC);
CREATE TABLE auth.sessions (
  token_hash bytea PRIMARY KEY, account_id uuid NOT NULL REFERENCES auth.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE TABLE auth.device_enrollments (          -- รหัสจับคู่เครื่องแบบใช้ครั้งเดียว
  code_hash bytea PRIMARY KEY, shop_id uuid NOT NULL REFERENCES pos.shops(id), register_id uuid NOT NULL,
  expires_at timestamptz NOT NULL, used_at timestamptz,
  FOREIGN KEY (shop_id, register_id) REFERENCES pos.registers (shop_id, id)
);
CREATE TABLE auth.device_credentials (
  token_hash bytea PRIMARY KEY, shop_id uuid NOT NULL, device_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
  FOREIGN KEY (shop_id, device_id) REFERENCES pos.devices (shop_id, id)
);

-- ============================================================================
-- Trigger
-- ============================================================================
-- 1) ให้เลข rev กับข้อมูลตั้งต้นทุกครั้งที่เปลี่ยน แถวใน shop_revs ถูกล็อกจนจบ transaction
--    เลขที่มองเห็นจึงเรียงตามลำดับ commit เครื่องที่ดึงข้อมูลจะไม่ข้ามรายการ
CREATE FUNCTION pos.bump_rev() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE s uuid := CASE WHEN TG_TABLE_NAME = 'shops' THEN (to_jsonb(NEW)->>'id')::uuid ELSE (to_jsonb(NEW)->>'shop_id')::uuid END;
BEGIN
  UPDATE pos.shop_revs SET last_rev = last_rev + 1 WHERE shop_id = s RETURNING last_rev INTO NEW.rev;
  IF NOT FOUND THEN NEW.rev := 0; END IF;       -- เฉพาะตอนสร้างร้าน
  RETURN NEW;
END $$;
CREATE FUNCTION pos.init_shop_rev() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN INSERT INTO pos.shop_revs (shop_id) VALUES (NEW.id); RETURN NULL; END $$;
CREATE TRIGGER shops_init_rev AFTER INSERT ON pos.shops FOR EACH ROW EXECUTE FUNCTION pos.init_shop_rev();

DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT table_name FROM information_schema.columns WHERE table_schema='pos' AND column_name='rev' LOOP
    EXECUTE format('CREATE TRIGGER bump_rev BEFORE INSERT OR UPDATE ON pos.%I FOR EACH ROW EXECUTE FUNCTION pos.bump_rev()', t);
    EXECUTE format('CREATE INDEX %I ON pos.%I (%s, rev)', t||'_rev', t, CASE WHEN t='shops' THEN 'id' ELSE 'shop_id' END);
  END LOOP;
END $$;

-- 2) ยอดคงเหลือ = ผลรวมของรายการเคลื่อนไหวเสมอ
CREATE FUNCTION pos.apply_stock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO pos.stock_balances AS b (shop_id, branch_id, product_id, on_hand_milli)
  VALUES (NEW.shop_id, NEW.branch_id, NEW.product_id, NEW.delta_milli)
  ON CONFLICT (shop_id, branch_id, product_id)
  DO UPDATE SET on_hand_milli = b.on_hand_milli + EXCLUDED.on_hand_milli, updated_at = now();
  RETURN NULL;
END $$;
CREATE TRIGGER apply_stock AFTER INSERT ON pos.stock_movements FOR EACH ROW EXECUTE FUNCTION pos.apply_stock();

-- 3) ตรวจตอน commit: หัวบิล รายการ และเงินที่รับ ต้องตรงกัน
CREATE FUNCTION pos.check_order() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE oid uuid; o pos.orders; i record; paid bigint;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN oid := NEW.id; ELSE oid := NEW.order_id; END IF;
  SELECT * INTO o FROM pos.orders WHERE shop_id = NEW.shop_id AND id = oid;
  SELECT count(*) n, coalesce(sum(gross_satang - line_discount_satang),0) items,
         coalesce(sum(bill_discount_satang),0) disc, coalesce(sum(service_charge_satang),0) svc,
         coalesce(sum(net_satang),0) net, coalesce(sum(net_satang) FILTER (WHERE tax_category='vat'),0) vatable
    INTO i FROM pos.order_items WHERE shop_id = NEW.shop_id AND order_id = oid;
  SELECT coalesce(sum(amount_satang),0) INTO paid FROM pos.payments WHERE shop_id = NEW.shop_id AND order_id = oid;
  IF o.id IS NULL OR i.n <> o.line_count OR i.items <> o.items_satang OR i.disc <> o.bill_discount_satang OR i.svc <> o.service_charge_satang
     OR i.net <> o.total_satang OR paid <> o.total_satang
     OR (o.vat_rate_bp IS NOT NULL AND i.vatable <> o.vatable_gross_satang) THEN
    RAISE EXCEPTION 'order % does not balance', oid USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_balanced AFTER INSERT ON pos.orders      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos.check_order();
CREATE CONSTRAINT TRIGGER order_balanced AFTER INSERT ON pos.order_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos.check_order();
CREATE CONSTRAINT TRIGGER order_balanced AFTER INSERT ON pos.payments    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos.check_order();

-- 4) ตรวจตอน commit: ใบคืนตรงกับรายการของมัน และทุกใบรวมกันไม่เกินบิลเดิม (ล็อกตามบิล กันสองเครื่องคืนพร้อมกัน)
CREATE FUNCTION pos.check_refund() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE r pos.refunds; o pos.orders; s record; t record; rid uuid; vatable_left bigint;
BEGIN
  IF TG_TABLE_NAME = 'refunds' THEN rid := NEW.id; ELSE rid := NEW.refund_id; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.order_id::text, 0));
  SELECT * INTO r FROM pos.refunds WHERE shop_id = NEW.shop_id AND id = rid;
  SELECT * INTO o FROM pos.orders  WHERE shop_id = NEW.shop_id AND id = r.order_id;
  SELECT count(*) n, coalesce(sum(ri.net_satang),0) net,
         coalesce(sum(ri.net_satang) FILTER (WHERE oi.tax_category = 'vat'),0) vatable INTO s
    FROM pos.refund_items ri JOIN pos.order_items oi USING (shop_id, order_id, line_no)
    WHERE ri.shop_id = NEW.shop_id AND ri.refund_id = rid;
  IF r.id IS NULL OR o.id IS NULL OR s.n <> r.line_count OR s.net <> r.total_satang
     OR r.vatable_gross_satang <> (CASE WHEN o.vat_rate_bp IS NULL THEN 0 ELSE s.vatable END)
     OR r.exempt_satang        <> (CASE WHEN o.vat_rate_bp IS NULL THEN 0 ELSE s.net - s.vatable END) THEN
    RAISE EXCEPTION 'refund % does not balance', rid USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pos.order_items oi JOIN pos.refund_items ri USING (shop_id, order_id, line_no)
    WHERE oi.shop_id = NEW.shop_id AND oi.order_id = r.order_id
    GROUP BY oi.line_no, oi.qty_milli, oi.net_satang
    HAVING sum(ri.qty_milli) > oi.qty_milli OR sum(ri.net_satang) > oi.net_satang) THEN
    RAISE EXCEPTION 'refund % exceeds order', rid USING ERRCODE = 'check_violation';
  END IF;

  -- VAT ที่คืนสะสม = VAT ของบิล ลบ VAT ของยอดที่เหลือ ทยอยคืนกี่ครั้งเศษสตางค์ก็รวมได้เท่าบิลเดิม
  SELECT count(*) n, bool_or(kind = 'void') voided, sum(vatable_gross_satang) vatable, sum(vat_satang) vat INTO t
    FROM pos.refunds WHERE shop_id = NEW.shop_id AND order_id = r.order_id;
  vatable_left := o.vatable_gross_satang - t.vatable;
  IF t.vat <> (CASE WHEN o.vat_rate_bp IS NULL THEN 0 ELSE
       o.vat_satang - (2 * vatable_left * o.vat_rate_bp + 10000 + o.vat_rate_bp) / (2 * (10000 + o.vat_rate_bp)) END) THEN
    RAISE EXCEPTION 'refund % has wrong vat', rid USING ERRCODE = 'check_violation';
  END IF;

  -- void คือยกเลิกทั้งบิล จึงต้องเป็นใบคืนใบเดียวและครบทุกรายการ
  IF t.voided AND (t.n > 1 OR EXISTS (
    SELECT 1 FROM pos.order_items oi LEFT JOIN pos.refund_items ri USING (shop_id, order_id, line_no)
    WHERE oi.shop_id = NEW.shop_id AND oi.order_id = r.order_id
      AND (ri.qty_milli, ri.net_satang) IS DISTINCT FROM (oi.qty_milli, oi.net_satang))) THEN
    RAISE EXCEPTION 'void % does not cover order', rid USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER refund_ok AFTER INSERT ON pos.refunds      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos.check_refund();
CREATE CONSTRAINT TRIGGER refund_ok AFTER INSERT ON pos.refund_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pos.check_refund();

-- ============================================================================
-- แยกข้อมูลร้าน: เปิด RLS ทุกตารางใน schema pos
-- ============================================================================
DO $$ DECLARE t text; k text; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'pos' LOOP
    k := CASE WHEN t = 'shops' THEN 'id' ELSE 'shop_id' END;
    EXECUTE format('ALTER TABLE pos.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON pos.%I TO pos_app USING (%I = (SELECT pos.current_shop())) WITH CHECK (%I = (SELECT pos.current_shop()))', t, k, k);
  END LOOP;
END $$;

-- ============================================================================
-- สิทธิ์: บิล เอกสาร สต๊อก และประวัติ เพิ่มได้อย่างเดียว ไม่มีใครใน API แก้หรือลบได้
-- ============================================================================
-- ฟังก์ชันใหม่ต้องให้สิทธิ์เองเป็นรายตัว
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA pos FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos.current_shop() TO pos_app;

GRANT USAGE ON SCHEMA pos, ref TO pos_app;
GRANT SELECT ON ref.vat_rates TO pos_app;
GRANT SELECT ON ALL TABLES IN SCHEMA pos TO pos_app;
GRANT INSERT ON ALL TABLES IN SCHEMA pos TO pos_app;
REVOKE INSERT ON pos.stock_balances, pos.shop_revs, pos.subscription_payments, pos.entitlements FROM pos_app;
GRANT UPDATE ON pos.shops, pos.branches, pos.registers, pos.devices, pos.staff, pos.categories,
  pos.products, pos.product_barcodes, pos.modifier_groups, pos.modifiers, pos.product_modifier_groups TO pos_app;
GRANT UPDATE (resolved_at, resolution) ON pos.sync_quarantine TO pos_app;
GRANT UPDATE (status) ON pos.sync_ops TO pos_app;

GRANT USAGE ON SCHEMA auth TO pos_auth;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA auth TO pos_auth;

-- ค่าสมาชิก: API ของร้านอ่านได้อย่างเดียว จึงต่ออายุให้ตัวเองไม่ได้
GRANT USAGE ON SCHEMA pos TO pos_billing;
GRANT SELECT ON pos.shops, pos.subscription_payments, pos.entitlements TO pos_billing;
GRANT INSERT ON pos.subscription_payments, pos.entitlements TO pos_billing;
GRANT UPDATE ON pos.entitlements TO pos_billing;
CREATE POLICY billing ON pos.shops FOR SELECT TO pos_billing USING (true);
CREATE POLICY billing ON pos.subscription_payments TO pos_billing USING (true) WITH CHECK (true);
CREATE POLICY billing ON pos.entitlements TO pos_billing USING (true) WITH CHECK (true);
