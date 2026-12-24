-- สร้างบทบาทของระบบ รันโดยผู้ดูแลเซิร์ฟเวอร์ฐานข้อมูลก่อน migration หรือกู้ข้อมูลครั้งแรกของแต่ละฐาน และรันซ้ำได้
-- ใช้: psql "<URL ของผู้ดูแล>" -v ON_ERROR_STOP=1 -f roles.sql
-- ไฟล์นี้ไม่ตั้งรหัสผ่าน จึงยังล็อกอินไม่ได้จนกว่าจะสั่ง \password <บทบาท> ใน psql
DO $$
DECLARE
  role_name text;
BEGIN
  -- pos_owner รัน migration และสำรองข้อมูล, pos_app คือ API, pos_auth ยืนยันตัวตน, pos_billing บันทึกค่าสมาชิก
  FOREACH role_name IN ARRAY ARRAY['pos_owner', 'pos_app', 'pos_auth', 'pos_billing'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', role_name);
    END IF;
  END LOOP;
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CREATE ON DATABASE %I TO pos_owner', current_database());
END $$;
