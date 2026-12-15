import { loadConfig } from '../config.ts';
import { configurePersonalData } from '../personal-data.ts';
import { createDb, migrateToLatest } from './index.ts';

const config = loadConfig();
// Migration 0016 encrypts personal fields of existing audit entries (ADR-26).
configurePersonalData({
  key: config.PERSONAL_DATA_KEY,
  previousKeys: config.PERSONAL_DATA_KEY_PREVIOUS,
});
const db = createDb(config.DATABASE_URL, 1);
const applied = await migrateToLatest(db);
console.log(JSON.stringify({ level: 'info', msg: 'migrations applied', applied }));
await db.destroy();
