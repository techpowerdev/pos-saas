-- รันใน SQL Editor ของ Neon หลัง scripts/db/roles.sql
-- ตั้งรหัสผ่านสุ่มให้ทุกบทบาท แล้วแสดงค่าที่ต้องนำไปวาง รันซ้ำคือเปลี่ยนรหัสทั้งหมด
-- แก้บรรทัดนี้เป็น host ของ Neon แบบไม่มี -pooler ก่อนรัน
SELECT set_config('trial.host', 'ep-xxxx.ap-southeast-1.aws.neon.tech', false);

DO $$
DECLARE
  role_name text;
  new_password text;
BEGIN
  IF current_setting('trial.host') LIKE 'ep-xxxx.%' OR current_setting('trial.host') LIKE '%-pooler.%' THEN
    RAISE EXCEPTION 'แก้ host ในบรรทัดแรกก่อน และใช้แบบที่ไม่มี -pooler';
  END IF;
  FOREACH role_name IN ARRAY ARRAY['pos_owner', 'pos_app', 'pos_auth', 'pos_billing'] LOOP
    new_password := 'Pos-' || gen_random_uuid();
    EXECUTE format('ALTER ROLE %I PASSWORD %L', role_name, new_password);
    PERFORM set_config('trial.' || role_name, new_password, false);
  END LOOP;
  PERFORM set_config('trial.key', gen_random_uuid()::text || gen_random_uuid()::text, false);
END $$;

SELECT place AS "วางที่", name AS "ชื่อ",
  CASE WHEN role_name IS NULL THEN current_setting('trial.key')
    ELSE format('postgresql://%s:%s@%s/%s?sslmode=verify-full', role_name,
      current_setting('trial.' || role_name), current_setting('trial.host'), current_database())
  END AS "ค่า"
FROM (VALUES
  (1, 'GitHub', 'MIGRATION_DATABASE_URL', 'pos_owner'),
  (2, 'Render', 'DATABASE_URL', 'pos_app'),
  (3, 'Render', 'AUTH_DATABASE_URL', 'pos_auth'),
  (4, 'Render', 'BILLING_DATABASE_URL', 'pos_billing'),
  (5, 'GitHub และ Render', 'FRONT_PROXY_KEY', NULL)
) AS t (position, place, name, role_name)
ORDER BY position;
