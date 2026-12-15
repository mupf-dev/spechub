import { loadConfig } from '../config.ts';
import { configurePersonalData } from '../personal-data.ts';
import { createDb, migrateDatabase } from './index.ts';

const config = loadConfig();
// Migration 0016 encrypts personal fields of existing audit entries (ADR-26).
configurePersonalData({
  key: config.PERSONAL_DATA_KEY,
  previousKeys: config.PERSONAL_DATA_KEY_PREVIOUS,
});
const db = createDb(config.DATABASE_URL, 1);
try {
  const { applied, role } = await migrateDatabase(config, db, (msg) =>
    console.log(JSON.stringify({ level: 'warn', msg })),
  );
  console.log(
    JSON.stringify({ level: 'info', msg: 'migrations applied', applied, runtimeRole: role }),
  );
} finally {
  await db.destroy();
}
