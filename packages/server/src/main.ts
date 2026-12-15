import {
  adapterRegistry,
  ConfigError,
  createDb,
  createSetupTokenIfNeeded,
  ensureDefaultWorkspace,
  loadConfig,
  migrateDatabase,
  seedDefaultWorkingAgreement,
  retentionPeriods,
  startDeviationJob,
  startOutboxWorker,
  startRetentionJob,
  type RetentionJob,
  type DeviationJob,
  startCatalogUpdateWorker,
  type CatalogUpdateWorker,
  type OutboxWorker,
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
    // REQ-1.35: migrations with the owner role (MIGRATION_DATABASE_URL), runtime role DML only.
    const { applied, role } = await migrateDatabase(config, db, (msg) => app.log.warn(msg));
    app.log.info({ applied, runtimeRole: role }, 'migrations up to date');
    await ensureDefaultWorkspace(db);
    // Existing installations get the default working agreement once (never overwritten).
    await seedDefaultWorkingAgreement(db);
    if (config.SEED_SAMPLE_DATA) await seedSampleData(db, app.log);
    if (config.localEnabled) {
      // First admin (ADR-25): one-time setup link, printed once per start while no admin exists.
      const setup = await createSetupTokenIfNeeded(db);
      if (setup) {
        const setupUrl = new URL(`/setup?token=${setup.token}`, config.PUBLIC_URL).href;
        app.log.warn(
          { setupUrl, expiresAt: setup.expiresAt },
          'No workspace admin with a local password exists. Open the one-time setup link to create one (valid 24 h, single use). Alternatively: node packages/server/src/cli.ts create-admin --email <e-mail> --name <name>',
        );
      }
    }
    if (!config.WEBHOOK_SECRET_KEY) {
      const hooks = await db
        .selectFrom('webhooks')
        .select('id')
        .where('active', '=', true)
        .limit(1)
        .execute();
      if (hooks.length > 0) {
        throw new Error(
          'Active webhooks exist but WEBHOOK_SECRET_KEY is not set; set the key used when they were created.',
        );
      }
    }
  } catch (err) {
    app.log.fatal({ err }, 'startup failed');
    await db.destroy();
    process.exit(1);
  }
  if (config.sessionSecretGenerated)
    app.log.warn(
      'SESSION_SECRET is not set: using a random secret for this process. Pending OIDC sign-ins fail after a restart and across instances; set SESSION_SECRET (at least 32 characters).',
    );
  if (config.personalDataKeyDerived)
    app.log.warn(
      'PERSONAL_DATA_KEY is not set: personal data in the audit log is encrypted with a development key derived from SESSION_SECRET (or a fixed public value). Set PERSONAL_DATA_KEY (at least 32 characters) before storing real personal data; see docs/operations.md.',
    );
  if (config.DEV_LOGIN)
    app.log.warn(
      'DEV_LOGIN is enabled: anyone can sign in with any e-mail address. Never use in production.',
    );

  if (config.WEBHOOK_ALLOW_PRIVATE)
    app.log.warn(
      'WEBHOOK_ALLOW_PRIVATE is enabled: webhooks may target private and loopback addresses. Never use in production.',
    );

  // Outbox worker (ADR-12): webhooks and integration adapters, in this process.
  let worker: OutboxWorker | null = null;
  if (config.OUTBOX_INTERVAL_MS > 0) {
    worker = startOutboxWorker(db, {
      intervalMs: config.OUTBOX_INTERVAL_MS,
      adapters: adapterRegistry,
      log: (level, msg, extra) => app.log[level](extra ?? {}, msg),
    });
  }
  // Catalog update sources (REQ-2.8): due sources are checked daily/weekly, drafts only.
  let catalogUpdates: CatalogUpdateWorker | null = null;
  if (config.CATALOG_UPDATE_INTERVAL_MS > 0) {
    catalogUpdates = startCatalogUpdateWorker(db, {
      intervalMs: config.CATALOG_UPDATE_INTERVAL_MS,
      log: (level, msg, extra) => app.log[level](extra ?? {}, msg),
    });
  }

  // Deviation reminders and overdue marking (ADR-23); an advisory lock keeps it single.
  let deviations: DeviationJob | null = null;
  if (config.DEVIATION_CHECK_INTERVAL_MS > 0) {
    deviations = startDeviationJob(db, {
      intervalMs: config.DEVIATION_CHECK_INTERVAL_MS,
      log: (level, msg, extra) => app.log[level](extra ?? {}, msg),
    });
  }

  // Retention of technical data (REQ-1.38): sessions, outbox, deliveries, one-time links.
  let retention: RetentionJob | null = null;
  if (config.RETENTION_INTERVAL_MS > 0) {
    retention = startRetentionJob(db, {
      intervalMs: config.RETENTION_INTERVAL_MS,
      periods: retentionPeriods(config),
      log: (level, msg, extra) => app.log[level](extra ?? {}, msg),
    });
  }

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    try {
      await app.close();
      await worker?.stop();
      await deviations?.stop();
      await retention?.stop();
      await catalogUpdates?.stop();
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
