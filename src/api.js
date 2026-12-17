// HTTP API used by the VYRON app: Discord sign-up/login, licence status, key redemption.
const express = require('express');
const crypto = require('crypto');
const { q, now, audit } = require('./db');
const L = require('./licences');

const PUBLIC_URL = ((/^https?:\/\//.test(process.env.PUBLIC_URL || '') && process.env.PUBLIC_URL) || `http://localhost:${process.env.PORT || process.env.SERVER_PORT || 3000}`).replace(/\/$/, '');
const REDIRECT_URI = `${PUBLIC_URL}/auth/discord/callback`;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const GUILD_ID = process.env.DISCORD_GUILD_ID;
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
const AUTO_JOIN = process.env.AUTO_JOIN_SERVER !== 'false';
const OFFLINE_GRACE_MS = 3 * L.DAY; // how long the app may run Premium without reaching the server

const token = () => crypto.randomBytes(32).toString('base64url');

// very small in-memory rate limiter
const hits = new Map();
function limit(max, windowMs) {
  return (req, res, next) => {
    const k = req.ip + req.path, t = now();
    const h = (hits.get(k) || []).filter((x) => t - x < windowMs);
    h.push(t); hits.set(k, h);
    if (h.length > max) return res.status(429).json({ error: 'Too many requests. Slow down.' });
    next();
  };
}

function auth(req, res, next) {
  const m = (req.headers.authorization || '').match(/^Bearer (.+)$/);
  const s = m && q('SELECT * FROM sessions WHERE token = ?').get(m[1]);
  if (!s) return res.status(401).json({ error: 'Not signed in.' });
  const u = L.getUser(s.discord_id);
  if (u && u.banned) return res.status(403).json({ error: 'This account is banned.', banned: true });
  q('UPDATE sessions SET last_seen = ?, app_version = COALESCE(?, app_version) WHERE token = ?').run(now(), req.headers['x-vyron-version'] || null, s.token);
  q('UPDATE users SET last_seen = ? WHERE discord_id = ?').run(now(), s.discord_id);
  req.session = s; req.user = u;
  next();
}

const avatarUrl = (u) => (u && u.avatar ? `https://cdn.discordapp.com/avatars/${u.discord_id}/${u.avatar}.png?size=128` : null);

function meResponse(user, hwid) {
  const st = L.statusFor(user.discord_id, hwid);
  const licence = st.active ? { active: true, plan: st.plan, expiresAt: st.expiresAt, lifetime: st.lifetime } : { active: false, reason: st.reason, msg: st.msg };
  // signed token lets the app keep Premium briefly while offline, only on this PC
  const signed = st.active ? L.sign({ did: user.discord_id, hwid, plan: st.plan, exp: st.expiresAt, chk: now() + OFFLINE_GRACE_MS, iat: now() }) : null;
  return { user: { id: user.discord_id, username: user.username, avatar: avatarUrl(user) }, licence, signed, serverTime: now() };
}

function page(title, body, ok = true) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
  body{margin:0;height:100vh;display:grid;place-items:center;background:radial-gradient(700px 400px at 50% 0,#4a0509,#060607 70%);color:#ececef;font-family:'Segoe UI',system-ui,sans-serif}
  .c{text-align:center;padding:44px 54px;border-radius:18px;background:#111114;border:1px solid ${ok ? 'rgba(236,28,42,.45)' : 'rgba(245,158,11,.5)'};box-shadow:0 0 60px rgba(236,28,42,.2)}
  h1{margin:0 0 10px;font-size:28px}h1 b{color:#ff3744;letter-spacing:.2em}p{color:#9b9ba3;font-size:16px;margin:0}</style></head>
  <body><div class="c"><h1><b>VYRON</b></h1><h1>${title}</h1><p>${body}</p></div></body></html>`;
}

function createApi() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '20kb' }));
  // the app's window runs on its own localhost port, so allow cross-origin calls (no cookies are used)
  app.use((req, res, next) => {
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Vyron-Hwid, X-Vyron-Version', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.get('/', (req, res) => res.json({ name: 'VYRON licence server', ok: true }));
  app.get('/api/health', (req, res) => res.json({ ok: true, time: now() }));

  // 1) app asks to start sign-in; opens the returned URL in the browser
  app.post('/api/auth/start', limit(20, 60000), (req, res) => {
    if (!CLIENT_ID || !CLIENT_SECRET) return res.status(500).json({ error: 'Server is missing DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET.' });
    const state = token();
    q('INSERT INTO pending_logins (state, hwid, created_at) VALUES (?, ?, ?)').run(state, String(req.body.hwid || '').slice(0, 128) || null, now());
    q('DELETE FROM pending_logins WHERE created_at < ?').run(now() - 15 * 60000);
    const scope = AUTO_JOIN && GUILD_ID && BOT_TOKEN ? 'identify guilds.join' : 'identify';
    const url = `https://discord.com/oauth2/authorize?client_id=${CLIENT_ID}&response_type=code&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&scope=${encodeURIComponent(scope)}&state=${state}&prompt=consent`;
    res.json({ state, url });
  });

  // 2) Discord sends the user back here
  app.get('/auth/discord/callback', async (req, res) => {
    const { code, state, error } = req.query;
    const p = state && q('SELECT * FROM pending_logins WHERE state = ?').get(String(state));
    if (!p) return res.status(400).send(page('Link expired', 'Go back to VYRON and press Continue with Discord again.', false));
    if (error || !code) {
      q('UPDATE pending_logins SET error = ? WHERE state = ?').run('cancelled', p.state);
      return res.send(page('Sign-in cancelled', 'You can close this tab and try again in VYRON.', false));
    }
    try {
      const tr = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'authorization_code', code: String(code), redirect_uri: REDIRECT_URI }),
      });
      const tok = await tr.json();
      if (!tok.access_token) throw new Error(tok.error_description || tok.error || 'token exchange failed');
      const me = await (await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${tok.access_token}` } })).json();
      if (!me.id) throw new Error('could not read Discord profile');
      const user = L.upsertUser(me.id, me.global_name || me.username, me.avatar);
      if (user.banned) {
        q('UPDATE pending_logins SET error = ? WHERE state = ?').run('banned', p.state);
        return res.send(page('Account banned', 'This Discord account is banned from VYRON.', false));
      }
      // optionally add them to your Discord server
      if (AUTO_JOIN && GUILD_ID && BOT_TOKEN && String(tok.scope || '').includes('guilds.join')) {
        fetch(`https://discord.com/api/guilds/${GUILD_ID}/members/${me.id}`, {
          method: 'PUT', headers: { Authorization: `Bot ${BOT_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ access_token: tok.access_token }),
        }).catch(() => {});
      }
      const t = token();
      q('INSERT INTO sessions (token, discord_id, hwid, created_at, last_seen) VALUES (?, ?, ?, ?, ?)').run(t, me.id, p.hwid, now(), now());
      q('UPDATE pending_logins SET token = ?, discord_id = ? WHERE state = ?').run(t, me.id, p.state);
      audit(me.id, 'login', me.id, p.hwid);
      res.send(page('Account linked!', `Signed in as <b style="color:#fff">${String(user.username || me.username).replace(/[<>&]/g, '')}</b>. You can close this tab and go back to VYRON.`));
    } catch (e) {
      q('UPDATE pending_logins SET error = ? WHERE state = ?').run(String(e.message), p.state);
      res.status(500).send(page('Something went wrong', 'Discord sign-in failed. Close this tab and try again.', false));
    }
  });

  // 3) app polls until the browser step is done
  app.get('/api/auth/poll', limit(120, 60000), (req, res) => {
    const p = q('SELECT * FROM pending_logins WHERE state = ?').get(String(req.query.state || ''));
    if (!p) return res.status(404).json({ status: 'expired' });
    if (p.error) return res.json({ status: 'error', error: p.error });
    if (!p.token) return res.json({ status: 'pending' });
    q('DELETE FROM pending_logins WHERE state = ?').run(p.state);
    res.json(Object.assign({ status: 'done', token: p.token }, meResponse(L.getUser(p.discord_id), p.hwid)));
  });

  app.get('/api/me', auth, (req, res) => {
    const hwid = String(req.headers['x-vyron-hwid'] || req.session.hwid || '').slice(0, 128) || null;
    res.json(meResponse(req.user, hwid));
  });

  app.post('/api/licence/redeem', auth, limit(10, 60000), (req, res) => {
    const hwid = String(req.headers['x-vyron-hwid'] || req.session.hwid || '').slice(0, 128) || null;
    const r = L.redeem(req.user.discord_id, req.body.key, hwid);
    if (!r.ok) return res.status(400).json({ ok: false, msg: r.msg });
    res.json(Object.assign({ ok: true, msg: r.msg }, meResponse(L.getUser(req.user.discord_id), hwid)));
  });

  app.post('/api/logout', auth, (req, res) => {
    q('DELETE FROM sessions WHERE token = ?').run(req.session.token);
    res.json({ ok: true });
  });

  app.get('/api/public-key', (req, res) => res.json({ key: L.PUBLIC_KEY_B64 }));
  return app;
}

module.exports = { createApi, PUBLIC_URL, REDIRECT_URI };
