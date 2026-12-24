import { loadMigrationConfig, migrate } from './platform/index.ts';

async function main(): Promise<void> {
  const config = loadMigrationConfig(process.env);
  const applied = await migrate(config.MIGRATION_DATABASE_URL, config.MIGRATIONS_DIR);
  console.log(applied.length > 0 ? `รันแล้ว: ${applied.join(', ')}` : 'ไม่มี migration ใหม่');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'รัน migration ไม่สำเร็จ');
  process.exit(1);
});
