-- ตัวเลือกที่หน้าขายเลือกไว้ให้ กลุ่มที่ต้องเลือกมีหนึ่งตัวเสมอ
ALTER TABLE pos.modifiers ADD COLUMN is_default boolean NOT NULL DEFAULT false;
