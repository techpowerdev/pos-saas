import { createApp } from './app.ts';
import { createPool, loadConfig, shutdownOnSignal } from './platform/index.ts';

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const pool = createPool(config.DATABASE_URL, (error) =>
    app.log.error({ err: error }, 'idle database connection failed'),
  );
  const app = createApp({ database: pool, logLevel: config.LOG_LEVEL, webDir: config.WEB_DIR });

  shutdownOnSignal({
    timeoutMs: config.SHUTDOWN_TIMEOUT_MS,
    onError: (error) => app.log.error({ err: error }, 'shutdown failed'),
    close: async () => {
      await app.close();
      await pool.end();
    },
  });

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'เริ่มระบบไม่สำเร็จ');
  process.exit(1);
});
