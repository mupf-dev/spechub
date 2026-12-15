import { loadConfig } from '../config.ts';
import { createDb, migrateDatabase } from './index.ts';

const config = loadConfig();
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
