/**
 * `pnpm --filter @whombat/server db:ensure`, which `pnpm dev` runs first: makes the database `DATABASE_URL` names when
 * it isn't there yet, so a worktree with a database of its own (its root `.env`) starts on the shared development
 * Postgres without a manual step. Development only, on this machine's Postgres; it never drops or changes anything.
 */
import postgres from 'postgres';
import { loadConfig, loadDotEnv } from '../config';

loadDotEnv();
const { DATABASE_URL, NODE_ENV } = loadConfig();
const url = new URL(DATABASE_URL);
const name = decodeURIComponent(url.pathname.slice(1));
const local = ['localhost', '127.0.0.1', '[::1]', ''].includes(url.hostname);
if (NODE_ENV === 'production' || !local || !name) process.exit(0);

const admin = new URL(DATABASE_URL);
admin.pathname = '/postgres';
const sql = postgres(admin.toString(), { max: 1, onnotice: () => {} });
try {
  const [found] = await sql`select 1 as found from pg_database where datname = ${name}`;
  if (!found) {
    await sql.unsafe(`create database "${name.replaceAll('"', '""')}"`);
    console.log(`[dev] made the database ${name}`);
  }
} catch (error) {
  // The server says itself when it can't reach its database; this step only saves a manual one.
  console.warn(`[dev] couldn't check the database ${name}: ${(error as Error).message}`);
} finally {
  await sql.end();
}
