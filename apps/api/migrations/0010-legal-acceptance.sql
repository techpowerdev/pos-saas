-- ข้อความของข้อตกลงที่ประกาศแล้ว แก้หรือลบไม่ได้ ประกาศผิดให้ประกาศฉบับใหม่ (ADR F5-01)
CREATE TABLE auth.legal_editions (
  edition integer PRIMARY KEY CHECK (edition > 0),
  terms text NOT NULL, data_processing text NOT NULL, privacy text NOT NULL,
  texts_hash bytea NOT NULL CHECK (length(texts_hash) = 32),  -- SHA-256 ของข้อความทั้งสาม
  effective_on date NOT NULL,                                 -- วันตามเวลาไทย
  published_at timestamptz NOT NULL DEFAULT now(),
  published_by text NOT NULL,                                 -- เบอร์ของทีมงาน
  UNIQUE (edition, texts_hash)
);

-- หลักฐานว่าใครยอมรับฉบับไหน เบอร์และชื่อเป็นค่าตอนยอมรับ ห้ามแก้ตามเบอร์หรือชื่อใหม่
CREATE TABLE auth.legal_acceptances (
  shop_id uuid NOT NULL REFERENCES pos.shops (id),
  edition integer NOT NULL,
  account_id uuid NOT NULL REFERENCES auth.accounts (id),
  phone_e164 text NOT NULL, owner_name text NOT NULL,
  texts_hash bytea NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, edition),
  FOREIGN KEY (edition, texts_hash) REFERENCES auth.legal_editions (edition, texts_hash)
);

GRANT SELECT, INSERT ON auth.legal_editions, auth.legal_acceptances TO pos_auth;
