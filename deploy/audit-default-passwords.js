'use strict';
/*
 * Read-only audit for known weak login passwords. Password hashes are never printed.
 * Usage: node deploy/audit-default-passwords.js /path/to/medical.sqlite
 */
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const file = process.argv[2] ? path.resolve(process.argv[2]) : '';
if (!file) {
  console.error('用法: node deploy/audit-default-passwords.js <medical.sqlite>');
  process.exit(1);
}

const weakPasswords = ['12345', '123456', '12345678', 'password', 'admin', 'qwerty'];
function verify(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const got = crypto.scryptSync(password, parts[1], 32);
    const want = Buffer.from(parts[2], 'hex');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch (error) {
    return false;
  }
}

const db = new Database(file, { readonly: true, fileMustExist: true });
try {
  const users = db.prepare('SELECT username,role,status,password_hash FROM users ORDER BY username').all()
    .map(user => ({
      username: user.username,
      role: user.role,
      status: user.status,
      weakPassword: weakPasswords.find(password => verify(password, user.password_hash)) || null
    }));
  console.log(JSON.stringify({
    ok: true,
    quickCheck: db.pragma('quick_check', { simple: true }),
    users,
    weakAccountCount: users.filter(user => user.weakPassword).length
  }, null, 2));
} finally {
  db.close();
}
