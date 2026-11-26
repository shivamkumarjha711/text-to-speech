import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { config } from '../config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(here, '../../migrations');

async function main() {
  const admin = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    multipleStatements: true,
  });

  await admin.query(
    `CREATE DATABASE IF NOT EXISTS \`${config.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
  );
  await admin.end();

  const db = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    multipleStatements: true,
  });

  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       VARCHAR(160) NOT NULL PRIMARY KEY,
      applied_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  const files = (await fs.readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const [appliedRows] = await db.query('SELECT name FROM schema_migrations');
  const applied = new Set((appliedRows as { name: string }[]).map((r) => r.name));

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`= already applied  ${file}`);
      continue;
    }
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
    console.log(`> applying         ${file}`);
    await db.query(sql);
    await db.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
  }

  const [tables] = await db.query('SHOW TABLES');
  const names = (tables as Record<string, string>[]).map((t) => Object.values(t)[0]);
  console.log(`\nDatabase "${config.db.database}" ready — tables: ${names.join(', ')}`);
  await db.end();
}

main().catch((err) => {
  console.error('\nMigration failed:', err?.message ?? err);
  process.exit(1);
});
