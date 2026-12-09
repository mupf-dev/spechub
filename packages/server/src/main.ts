import {
  ConfigError,
  createDb,
  ensureDefaultWorkspace,
  loadConfig,
  migrateToLatest,
} from '@spechub/core';
import { buildApp } from './app.ts';
import { seedSampleData } from './seed.ts';

/** Server entry point: config from env, migrations, optional sample data, listen, graceful shutdown. */
async function main(): Promise<void> {
  const config = (() => {
    try {
      return loadConfig();
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(JSON.stringify({ level: 'fatal', msg: err.message }));
        process.exit(1);
      }
      throw err;
    }
  })();

  const db = createDb(config.DATABASE_URL);
  const app = await buildApp(config, db);
  try {
    const applied = await migrateToLatest(db);
    app.log.info({ applied }, 'migrations up to date');
    await ensureDefaultWorkspace(db);
    if (config.SEED_SAMPLE_DATA) await seedSampleData(db, app.log);
  } catch (err) {
    app.log.fatal({ err }, 'startup failed');
    await db.destroy();
    process.exit(1);
  }
  if (config.sessionSecretGenerated)
    app.log.warn(
      'SESSION_SECRET is not set: using a random secret for this process. Pending OIDC sign-ins fail after a restart and across instances; set SESSION_SECRET (at least 32 characters).',
    );
  if (config.DEV_LOGIN)
    app.log.warn(
      'DEV_LOGIN is enabled: anyone can sign in with any e-mail address. Never use in production.',
    );

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    try {
      await app.close();
      await db.destroy();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'shutdown failed');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: config.PORT, host: '0.0.0.0' });
}

void main();
