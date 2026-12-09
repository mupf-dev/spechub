import { loadConfig } from '../config.ts';
import { createDb, migrateToLatest } from './index.ts';

const config = loadConfig();
const db = createDb(config.DATABASE_URL, 1);
const applied = await migrateToLatest(db);
console.log(JSON.stringify({ level: 'info', msg: 'migrations applied', applied }));
await db.destroy();
