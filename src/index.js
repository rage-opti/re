// Starts the VYRON licence API and the Discord bot together.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const { createApi, PUBLIC_URL, REDIRECT_URI } = require('./api');
const { startBot } = require('./bot');
const { registerCommands } = require('./register');
const L = require('./licences');
const { startTunnel } = require('./tunnel');

const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 3000);
const missing = ['DISCORD_BOT_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_GUILD_ID'].filter((k) => !process.env[k]);

createApi().listen(PORT, () => {
  console.log('');
  console.log('  VYRON licence server running');
  console.log(`  API:          ${PUBLIC_URL}`);
  console.log(`  Redirect URL: ${REDIRECT_URI}   <- add this in the Discord Developer Portal (OAuth2 > Redirects)`);
  console.log(`  Public key:   ${L.PUBLIC_KEY_B64.slice(0, 32)}...`);
  if (missing.length) console.log(`\n  ! Missing in .env: ${missing.join(', ')}`);
  console.log('');
});

startTunnel();
const client = startBot();
if (client) client.once('clientReady', () => registerCommands().catch((e) => console.error('[bot] could not register commands:', e.message)));
