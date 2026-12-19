import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb } from './lib/db.js';
import { createApp, createSetupLink } from './lib/app.js';

const { PORT = '4613', DB_FILE = 'data/scheduler.db', BASE_URL = '', SMTP_URL, MAIL_FROM, TRUST_PROXY,
  TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, RENDER, RENDER_EXTERNAL_URL } = process.env;
const baseUrl = BASE_URL.replace(/\/+$/, '');

if (RENDER && !TURSO_DATABASE_URL) {
  console.error('Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Render first. Without them, everything would be lost each time the site restarts.');
  process.exit(1);
}
if (TURSO_DATABASE_URL && !TURSO_AUTH_TOKEN) {
  console.error('TURSO_AUTH_TOKEN is missing. Create a token for the database in Turso and add it.');
  process.exit(1);
}

let mailer = null;
if (SMTP_URL) {
  if (!MAIL_FROM) throw new Error('Set MAIL_FROM to the address invites are sent from.');
  const { default: nodemailer } = await import('nodemailer');
  // Give up quickly if the host blocks outgoing email, so the invite link still appears.
  const transport = nodemailer.createTransport({ url: SMTP_URL, connectionTimeout: 10000, greetingTimeout: 10000 });
  mailer = (message) => transport.sendMail({ from: MAIL_FROM, ...message });
}

if (!TURSO_DATABASE_URL) mkdirSync(dirname(DB_FILE), { recursive: true });
const db = await openDb(TURSO_DATABASE_URL ? { url: TURSO_DATABASE_URL, authToken: TURSO_AUTH_TOKEN } : { url: `file:${DB_FILE}` });
createApp({ db, baseUrl, mailer, trustProxy: TRUST_PROXY === '1' || !!RENDER }).listen(+PORT, async (err) => {
  if (err) throw err;
  const origin = baseUrl || RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
  console.log(`Team 4613 scheduler: ${origin}`);
  if (!await db.get('SELECT 1 FROM users')) {
    console.log(`\nNo accounts yet. Open this link to create the first captain account:\n${origin}${await createSetupLink(db)}\n`);
  }
});
