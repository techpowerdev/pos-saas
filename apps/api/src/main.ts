import { createApp } from './app.ts';
import { createDatabase, loadConfig, shutdownOnSignal } from './platform/index.ts';

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const database = createDatabase(config.DATABASE_URL, (error) =>
    app.log.error({ err: error }, 'idle database connection failed'),
  );
  const app = createApp({ database, logLevel: config.LOG_LEVEL, webDir: config.WEB_DIR });

  shutdownOnSignal({
    timeoutMs: config.SHUTDOWN_TIMEOUT_MS,
    onError: (error) => app.log.error({ err: error }, 'shutdown failed'),
    close: async () => {
      await app.close();
      await database.close();
    },
  });

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'เริ่มระบบไม่สำเร็จ');
  process.exit(1);
});
