// Licence logic shared by the HTTP API (used by the app) and the Discord bot.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { q, now, audit, DATA_DIR } = require('./db');

const DAY = 86400000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

// ---------- signing (ECDSA P-256; the app checks signatures with the public key) ----------
function loadSigningKey() {
  let pem = process.env.LICENCE_PRIVATE_KEY;
  if (pem) pem = pem.includes('BEGIN') ? pem.replace(/\\n/g, '\n') : Buffer.from(pem, 'base64').toString('utf8');
  else {
    const f = path.join(DATA_DIR, 'signing-key.pem');
    if (!fs.existsSync(f)) {
      const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
      fs.writeFileSync(f, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
      console.warn('[licences] Generated a new signing key at', f, '- the app must be rebuilt with its public key.');
    }
    pem = fs.readFileSync(f, 'utf8');
  }
  return crypto.createPrivateKey(pem);
}
const SIGNING_KEY = loadSigningKey();
const PUBLIC_KEY_B64 = crypto.createPublicKey(SIGNING_KEY).export({ type: 'spki', format: 'der' }).toString('base64');

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('sha256', Buffer.from(body), { key: SIGNING_KEY, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return body + '.' + sig;
}

// ---------- helpers ----------
function newKey() {
  const bytes = crypto.randomBytes(16);
  let s = '';
  for (let i = 0; i < 16; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
  return 'VYRON-' + s.match(/.{4}/g).join('-');
}
const normKey = (k) => String(k || '').trim().toUpperCase().replace(/\s+/g, '');

// "7d", "30", "1m", "3m", "1y", "lifetime" -> days (null = lifetime)
function parseDuration(s) {
  const v = String(s || '').trim().toLowerCase();
  if (['life', 'lifetime', 'perm', 'permanent', 'forever', 'never'].includes(v)) return null;
  const m = v.match(/^(\d+)\s*(d|day|days|w|week|weeks|m|mo|month|months|y|year|years)?$/);
  if (!m) throw new Error(`Couldn't read duration "${s}". Use e.g. 1d, 7d, 30d, 3m, 1y or lifetime.`);
  const n = +m[1], u = (m[2] || 'd')[0];
  const days = u === 'w' ? n * 7 : u === 'm' ? n * 30 : u === 'y' ? n * 365 : n;
  if (days < 1 || days > 36500) throw new Error('Duration must be between 1 day and 100 years.');
  return days;
}
const durationLabel = (days) => (days == null ? 'Lifetime' : `${days} day${days === 1 ? '' : 's'}`);

function timeLeft(expiresAt) {
  if (expiresAt == null) return 'Never expires (lifetime)';
  const ms = expiresAt - now();
  if (ms <= 0) return 'Expired';
  const d = Math.floor(ms / DAY), h = Math.floor((ms % DAY) / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m}m left` : `${m}m left`;
}

// ---------- users ----------
function upsertUser(id, username, avatar) {
  id = String(id); username = username == null ? null : String(username); avatar = avatar || null;
  const u = q('SELECT discord_id FROM users WHERE discord_id = ?').get(id);
  if (u) q('UPDATE users SET username = ?, avatar = ?, last_seen = ? WHERE discord_id = ?').run(username, avatar, now(), id);
  else { q('INSERT INTO users (discord_id, username, avatar, created_at, last_seen) VALUES (?, ?, ?, ?, ?)').run(id, username, avatar, now(), now()); audit(id, 'register', id, username); }
  return getUser(id);
}
const getUser = (id) => q('SELECT * FROM users WHERE discord_id = ?').get(String(id));

function setBanned(id, banned, reason, by) {
  if (!getUser(id)) q('INSERT INTO users (discord_id, created_at) VALUES (?, ?)').run(String(id), now());
  q('UPDATE users SET banned = ?, ban_reason = ? WHERE discord_id = ?').run(banned ? 1 : 0, banned ? reason || null : null, String(id));
  if (banned) q('DELETE FROM sessions WHERE discord_id = ?').run(String(id));
  audit(by, banned ? 'ban' : 'unban', id, reason);
}

// ---------- licences ----------
function createKeys({ count = 1, days = 30, plan = 'Premium', note = null, by = null }) {
  const keys = [];
  for (let i = 0; i < count; i++) {
    let k; do { k = newKey(); } while (q('SELECT 1 FROM licences WHERE key = ?').get(k));
    q('INSERT INTO licences (key, plan, duration_days, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(k, plan, days, note, by, now());
    keys.push(k);
  }
  audit(by, 'genkey', `${count} key(s)`, `${durationLabel(days)} ${plan}${note ? ' - ' + note : ''}`);
  return keys;
}

const getKey = (key) => q('SELECT * FROM licences WHERE key = ?').get(normKey(key));

// The licence that currently counts for a user (lifetime beats dated; later expiry wins).
function activeLicence(id) {
  const rows = q('SELECT * FROM licences WHERE redeemed_by = ? AND revoked = 0').all(String(id));
  const live = rows.filter((r) => r.expires_at == null || r.expires_at > now());
  if (!live.length) return null;
  live.sort((a, b) => (a.expires_at == null ? -1 : b.expires_at == null ? 1 : b.expires_at - a.expires_at));
  return live[0];
}

function redeem(id, key, hwid, by = id) {
  const k = getKey(key);
  if (!k) return { ok: false, msg: "That key doesn't exist. Check for typos." };
  if (k.revoked) return { ok: false, msg: 'That key has been revoked.' };
  if (k.redeemed_by && k.redeemed_by !== String(id)) return { ok: false, msg: 'That key has already been used by another account.' };
  if (k.redeemed_by === String(id)) return { ok: false, msg: 'You have already redeemed this key.' };
  const user = getUser(id);
  if (user && user.banned) return { ok: false, msg: 'This account is banned.' };
  const cur = activeLicence(id);
  let expires = null;
  if (k.duration_days != null) {
    // stack on top of time already left
    const base = cur && cur.expires_at != null && cur.expires_at > now() ? cur.expires_at : now();
    expires = cur && cur.expires_at == null ? null : base + k.duration_days * DAY;
  }
  const bindHwid = hwid || (cur && cur.hwid) || null;
  q('UPDATE licences SET redeemed_by = ?, redeemed_at = ?, expires_at = ?, hwid = ? WHERE key = ?').run(String(id), now(), expires, bindHwid, k.key);
  // older dated licences are folded into this one
  if (cur && cur.key !== k.key && cur.expires_at != null) q("UPDATE licences SET revoked = 1, revoked_reason = 'merged into ' || ? WHERE key = ?").run(k.key, cur.key);
  audit(by, 'redeem', id, `${k.key} (${durationLabel(k.duration_days)})`);
  return { ok: true, plan: k.plan, expiresAt: expires, msg: `Premium active: ${timeLeft(expires)}.` };
}

function giveLicence(id, days, plan, by) {
  const [key] = createKeys({ count: 1, days, plan, note: `given to ${id}`, by });
  return Object.assign(redeem(id, key, null, by), { key });
}

function removeLicence(id, reason, by) {
  const n = q('UPDATE licences SET revoked = 1, revoked_reason = ? WHERE redeemed_by = ? AND revoked = 0').run(reason || 'removed by admin', String(id)).changes;
  audit(by, 'remove', id, reason);
  return n;
}

function revokeKey(key, reason, by) {
  const n = q('UPDATE licences SET revoked = 1, revoked_reason = ? WHERE key = ?').run(reason || 'revoked by admin', normKey(key)).changes;
  if (n) audit(by, 'revoke', normKey(key), reason);
  return n;
}

function extend(id, days, by) {
  const cur = activeLicence(id);
  if (!cur) return { ok: false, msg: 'That user has no active licence. Use /license give instead.' };
  if (cur.expires_at == null) return { ok: false, msg: 'That user already has a lifetime licence.' };
  const exp = days == null ? null : cur.expires_at + days * DAY;
  q('UPDATE licences SET expires_at = ? WHERE key = ?').run(exp, cur.key);
  audit(by, 'extend', id, durationLabel(days));
  return { ok: true, expiresAt: exp };
}

function resetHwid(id, by) {
  const n = q('UPDATE licences SET hwid = NULL WHERE redeemed_by = ?').run(String(id)).changes;
  audit(by, 'resethwid', id);
  return n;
}

// What the app sees. Binds the licence to the first PC that checks it.
function statusFor(id, hwid) {
  const user = getUser(id);
  if (user && user.banned) return { active: false, reason: 'banned', msg: 'This account is banned.' };
  const lic = activeLicence(id);
  if (!lic) {
    const any = q('SELECT expires_at FROM licences WHERE redeemed_by = ? ORDER BY expires_at DESC LIMIT 1').get(String(id));
    return { active: false, reason: any ? 'expired' : 'none', msg: any ? 'Your licence has expired.' : 'No licence on this account.' };
  }
  if (hwid && !lic.hwid) { q('UPDATE licences SET hwid = ? WHERE key = ?').run(hwid, lic.key); lic.hwid = hwid; }
  if (hwid && lic.hwid && lic.hwid !== hwid) return { active: false, reason: 'hwid', msg: 'Your licence is locked to another PC. Ask staff for a HWID reset.' };
  return { active: true, plan: lic.plan, expiresAt: lic.expires_at, lifetime: lic.expires_at == null, key: lic.key };
}

function stats() {
  return {
    users: q('SELECT COUNT(*) n FROM users').get().n,
    active: q('SELECT COUNT(DISTINCT redeemed_by) n FROM licences WHERE revoked = 0 AND redeemed_by IS NOT NULL AND (expires_at IS NULL OR expires_at > ?)').get(now()).n,
    unused: q('SELECT COUNT(*) n FROM licences WHERE revoked = 0 AND redeemed_by IS NULL').get().n,
    lifetime: q('SELECT COUNT(*) n FROM licences WHERE revoked = 0 AND redeemed_by IS NOT NULL AND expires_at IS NULL').get().n,
    banned: q('SELECT COUNT(*) n FROM users WHERE banned = 1').get().n,
  };
}

module.exports = {
  DAY, sign, PUBLIC_KEY_B64, newKey, normKey, parseDuration, durationLabel, timeLeft,
  upsertUser, getUser, setBanned, createKeys, getKey, activeLicence, redeem, giveLicence,
  removeLicence, revokeKey, extend, resetHwid, statusFor, stats,
};
