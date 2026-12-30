-- การกู้ฐานข้อมูลแต่ละครั้ง scripts/db/mark-restored.sh เป็นคนเพิ่ม API อ่านได้อย่างเดียว (ADR A11-01)
CREATE TABLE ref.restores (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  restore_no  integer NOT NULL UNIQUE CHECK (restore_no > 0), -- ครั้งที่กู้ของทั้งระบบ คนกู้ระบุ เพราะแถวในตารางนี้ถูกกู้ย้อนไปด้วย
  restored_to timestamptz NOT NULL,                -- ข้อมูลที่กู้มาตรงถึงเวลานี้ หลังจากนั้นหายไป
  recorded_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON ref.restores TO pos_app;
