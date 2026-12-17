// End-to-end test without Discord: fakes Discord's OAuth endpoints and slash-command interactions.
const os = require('os'), fs = require('fs'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vyron-test-'));
Object.assign(process.env, { DISCORD_CLIENT_ID: '111', DISCORD_CLIENT_SECRET: 'x', DISCORD_GUILD_ID: '222', PORT: '0', AUTO_JOIN_SERVER: 'false' });

const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  url = String(url);
  if (url.includes('discord.com/api/oauth2/token')) return { json: async () => ({ access_token: 'at', scope: 'identify' }) };
  if (url.includes('discord.com/api/users/@me')) return { json: async () => ({ id: '900000000000000001', username: 'tester', global_name: 'Tester', avatar: null }) };
  return realFetch(url, opts);
};

const { createApi } = require('../src/api');
const { handle } = require('../src/bot');
const L = require('../src/licences');
const { commands } = require('../src/commands');

let ok = 0;
const pass = (m) => { ok++; console.log('  ✓', m); };

function fakeInteraction(commandName, sub, opts, { staff = true, user = { id: '900000000000000099', username: 'owner' } } = {}) {
  const out = {};
  return {
    out, commandName, user, memberPermissions: { has: () => staff }, member: null,
    options: {
      getSubcommand: () => sub || null,
      getString: (k) => opts[k] ?? null, getInteger: (k) => opts[k] ?? null, getUser: (k) => opts[k] ?? null,
    },
    reply: async (m) => { out.reply = m; }, followUp: async (m) => { out.reply = m; },
  };
}
const fakeClient = { channels: { fetch: async () => null }, guilds: { fetch: async () => { throw new Error('no'); } }, users: { fetch: async () => ({ send: async () => {} }) } };
const text = (r) => JSON.stringify(r.reply);

(async () => {
  const server = createApi().listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const j = async (p, o = {}) => { const r = await realFetch(base + p, o); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };
  const HWID = 'hwid-abc', HWID2 = 'hwid-other';

  // commands JSON is valid
  assert(commands.length === 8 && commands.every((c) => c.name && c.description)); pass(`${commands.length} slash commands defined`);

  // sign-up flow
  let r = await j('/api/auth/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hwid: HWID }) });
  assert(r.body.url.includes('discord.com/oauth2/authorize') && r.body.state); pass('auth/start returns Discord URL');
  const state = r.body.state;
  assert((await j(`/api/auth/poll?state=${state}`)).body.status === 'pending'); pass('poll pending before browser step');
  r = await j(`/auth/discord/callback?code=c&state=${state}`);
  assert(r.status === 200 && r.body.includes('Account linked')); pass('callback links account');
  r = await j(`/api/auth/poll?state=${state}`);
  assert(r.body.status === 'done' && r.body.token && r.body.user.username === 'Tester' && !r.body.licence.active); pass('poll returns token, no licence yet');
  const H = { authorization: `Bearer ${r.body.token}`, 'x-vyron-hwid': HWID, 'content-type': 'application/json' };

  // staff generates keys in Discord
  let i = fakeInteraction('genkey', null, { duration: '30d', amount: 3 });
  await handle(i, fakeClient);
  const keys = text(i.out).match(/VYRON(-[A-Z2-9]{4}){4}/g);
  assert(keys && keys.length === 3); pass('/genkey makes 3 keys');
  i = fakeInteraction('genkey', null, { duration: '7d' }, { staff: false });
  await handle(i, fakeClient); assert(text(i.out).includes('Only VYRON staff')); pass('non-staff blocked from /genkey');

  // redeem in app
  r = await j('/api/licence/redeem', { method: 'POST', headers: H, body: JSON.stringify({ key: 'VYRON-AAAA-BBBB-CCCC-DDDD' }) });
  assert(r.status === 400); pass('bad key rejected');
  r = await j('/api/licence/redeem', { method: 'POST', headers: H, body: JSON.stringify({ key: keys[0].toLowerCase() }) });
  assert(r.body.ok && r.body.licence.active && r.body.signed); pass('key redeemed in app');
  const days = (r.body.licence.expiresAt - Date.now()) / L.DAY; assert(days > 29.9 && days <= 30); pass('30 days left');
  r = await j('/api/licence/redeem', { method: 'POST', headers: H, body: JSON.stringify({ key: keys[0] }) });
  assert(r.status === 400); pass('same key cannot be used twice');

  // signature verifies with WebCrypto like the app does
  r = await j('/api/me', { headers: H });
  const [body, sig] = r.body.signed.split('.');
  const pub = await crypto.subtle.importKey('spki', Buffer.from(L.PUBLIC_KEY_B64, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const good = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(sig, 'base64url'), Buffer.from(body));
  assert(good); const p = JSON.parse(Buffer.from(body, 'base64url')); assert(p.hwid === HWID); pass('signed licence verifies with WebCrypto');
  const bad = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(sig, 'base64url'), Buffer.from(body + 'x'));
  assert(!bad); pass('tampered licence fails verification');

  // HWID lock
  r = await j('/api/me', { headers: { ...H, 'x-vyron-hwid': HWID2 } });
  assert(!r.body.licence.active && r.body.licence.reason === 'hwid'); pass('other PC refused (HWID lock)');
  const tester = { id: '900000000000000001', username: 'tester', send: async () => {} };
  i = fakeInteraction('license', 'resethwid', { user: tester }); await handle(i, fakeClient);
  r = await j('/api/me', { headers: { ...H, 'x-vyron-hwid': HWID2 } });
  assert(r.body.licence.active); pass('/license resethwid lets them move PC');

  // stacking + extend + info
  i = fakeInteraction('license', 'extend', { user: tester, duration: '7d' }); await handle(i, fakeClient);
  r = await j('/api/me', { headers: H });
  r = await j('/api/me', { headers: { ...H, 'x-vyron-hwid': HWID2 } });
  assert(Math.round((r.body.licence.expiresAt - Date.now()) / L.DAY) === 37); pass('/license extend adds 7 days');
  i = fakeInteraction('license', 'info', { user: tester }); await handle(i, fakeClient);
  assert(text(i.out).includes('Time left')); pass('/license info shows time left');
  i = fakeInteraction('mylicense', null, {}, { staff: false, user: tester }); await handle(i, fakeClient);
  assert(text(i.out).includes('Premium')); pass('/mylicense works for members');

  // remove + give
  i = fakeInteraction('license', 'remove', { user: tester, reason: 'test' }); await handle(i, fakeClient);
  r = await j('/api/me', { headers: { ...H, 'x-vyron-hwid': HWID2 } }); assert(!r.body.licence.active && !r.body.signed); pass('/license remove takes access away');
  i = fakeInteraction('license', 'give', { user: tester, duration: 'lifetime' }); await handle(i, fakeClient);
  r = await j('/api/me', { headers: { ...H, 'x-vyron-hwid': HWID2 } }); assert(r.body.licence.active && r.body.licence.lifetime); pass('/license give lifetime works');

  // key info / revoke / list, redeem from Discord
  i = fakeInteraction('key', 'info', { key: keys[1] }); await handle(i, fakeClient); assert(text(i.out).includes('Unused')); pass('/key info');
  i = fakeInteraction('key', 'revoke', { key: keys[1] }); await handle(i, fakeClient);
  i = fakeInteraction('redeem', null, { key: keys[1] }, { staff: false, user: { id: '900000000000000002', username: 'b' } }); await handle(i, fakeClient);
  assert(text(i.out).includes('❌')); pass('revoked key cannot be redeemed');
  i = fakeInteraction('redeem', null, { key: keys[2] }, { staff: false, user: { id: '900000000000000002', username: 'b' } }); await handle(i, fakeClient);
  assert(text(i.out).includes('Key redeemed')); pass('/redeem in Discord works');
  i = fakeInteraction('key', 'list', { status: 'all' }); await handle(i, fakeClient); assert((text(i.out).match(/VYRON-/g) || []).length >= 3); pass('/key list');
  i = fakeInteraction('stats', null, {}); await handle(i, fakeClient); assert(text(i.out).includes('Active licences')); pass('/stats');
  i = fakeInteraction('audit', null, {}); await handle(i, fakeClient); assert(text(i.out).includes('redeem')); pass('/audit');

  // ban signs them out
  i = fakeInteraction('user', 'ban', { user: tester, reason: 'chargeback' }); await handle(i, fakeClient);
  r = await j('/api/me', { headers: H }); assert(r.status === 401 || r.status === 403); pass('/user ban signs them out of the app');
  i = fakeInteraction('user', 'unban', { user: tester }); await handle(i, fakeClient);
  assert(!L.getUser(tester.id).banned); pass('/user unban');

  // big batch comes as a file
  i = fakeInteraction('genkey', null, { duration: '1y', amount: 40 }); await handle(i, fakeClient);
  assert(i.out.reply.files.length === 1); pass('/genkey 40 attaches a .txt');

  console.log(`\nAll ${ok} checks passed.`);
  server.close(); process.exit(0);
})().catch((e) => { console.error('\nFAILED:', e); process.exit(1); });
