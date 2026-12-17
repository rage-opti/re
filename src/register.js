// Registers the slash commands on your Discord server (guild commands appear instantly).
// Runs automatically when the server starts; can also be run alone: npm run register-commands
const { REST, Routes } = require('discord.js');
const commands = require('./commands');

async function registerCommands() {
  const { DISCORD_BOT_TOKEN: token, DISCORD_CLIENT_ID: appId, DISCORD_GUILD_ID: guildId } = process.env;
  if (!token || !appId || !guildId) throw new Error('DISCORD_BOT_TOKEN, DISCORD_CLIENT_ID and DISCORD_GUILD_ID must be set in .env');
  const rest = new REST({ version: '10' }).setToken(token);
  const list = Array.isArray(commands) ? commands : commands.commands;
  await rest.put(Routes.applicationGuildCommands(appId, guildId), { body: list });
  console.log(`[bot] Registered ${list.length} slash commands on your server.`);
}

module.exports = { registerCommands };

if (require.main === module) {
  require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
  registerCommands().catch((e) => { console.error(e.message); process.exit(1); });
}
