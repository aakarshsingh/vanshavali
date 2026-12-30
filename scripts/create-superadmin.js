require('dotenv').config({ quiet: true });
const readline = require('readline');
const pool = require('../src/db/client');
const { hashPassword } = require('../src/auth/credentials');
const { authCreateAdminSchema, formatZodError } = require('../src/validation/schemas');

async function createSuperAdmin({ username, password, db = pool }) {
  const parsed = authCreateAdminSchema.safeParse({
    username,
    password,
    role: 'super_admin',
  });
  if (!parsed.success) {
    throw new Error(formatZodError(parsed.error));
  }

  const cleanUsername = parsed.data.username;
  const existing = await db.query(
    'SELECT id FROM admin_user WHERE username = $1',
    [cleanUsername]
  );
  if (existing.rows[0]) {
    throw new Error(`Admin user "${cleanUsername}" already exists`);
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const { rows } = await db.query(
    `INSERT INTO admin_user (username, password_hash, role, is_active)
     VALUES ($1, $2, 'super_admin', TRUE)
     RETURNING id, username, role, is_active, created_at`,
    [cleanUsername, passwordHash]
  );
  return rows[0];
}

function parseArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return null;
}

function promptQuestion(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  try {
    const username = parseArg('--username')
      || process.env.SUPERADMIN_USERNAME
      || (await promptQuestion('Super-admin username: '));
    const password = process.env.SUPERADMIN_PASSWORD
      || (await promptQuestion('Super-admin password (min 8 chars): '));

    const created = await createSuperAdmin({ username, password, db: pool });
    console.log('Created super_admin "%s" (id: %s)', created.username, created.id);
  } catch (err) {
    console.error('Failed to create super_admin:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main();
}

module.exports = { createSuperAdmin };
