// Discord bot: admin + member slash commands for VYRON licences.
const { Client, GatewayIntentBits, EmbedBuilder, AttachmentBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { q, now } = require('./db');
const L = require('./licences');

const RED = 0xec1c2a, GOLD = 0xffc93c, GREY = 0x2b2b30;
const STAFF_ROLE_ID = process.env.STAFF_ROLE_ID || '';
const PREMIUM_ROLE_ID = process.env.PREMIUM_ROLE_ID || '';
const LOG_CHANNEL_ID = process.env.LOG_CHANNEL_ID || '';
const GUILD_ID = process.env.DISCORD_GUILD_ID || '';
const ADMIN_CMDS = new Set(['genkey', 'key', 'license', 'user', 'stats', 'audit']);
const ts = (ms) => (ms == null ? 'Never (lifetime)' : `<t:${Math.floor(ms / 1000)}:f> (<t:${Math.floor(ms / 1000)}:R>)`);
const embed = (title, color = RED) => new EmbedBuilder().setColor(color).setTitle(title).setFooter({ text: 'VYRON · Optimise · Enhance · Dominate' });

function isStaff(i) {
  if (i.memberPermissions && i.memberPermissions.has(PermissionFlagsBits.Administrator)) return true;
  if (STAFF_ROLE_ID) return !!(i.member && i.member.roles && i.member.roles.cache && i.member.roles.cache.has(STAFF_ROLE_ID));
  return !!(i.memberPermissions && i.memberPermissions.has(PermissionFlagsBits.ManageGuild));
}

function licenceEmbed(target, title = 'Licence info') {
  const u = L.getUser(target.id);
  const lic = L.activeLicence(target.id);
  const sess = q('SELECT * FROM sessions WHERE discord_id = ? ORDER BY last_seen DESC LIMIT 1').get(target.id);
  const e = embed(title, lic ? GOLD : GREY).setThumbnail(target.displayAvatarURL ? target.displayAvatarURL() : null)
    .addFields(
      { name: 'Member', value: `<@${target.id}>`, inline: true },
      { name: 'VYRON account', value: u && u.created_at ? `Registered ${ts(u.created_at)}` : 'Not registered in the app yet', inline: true },
      { name: 'Status', value: u && u.banned ? `⛔ Banned${u.ban_reason ? ` (${u.ban_reason})` : ''}` : lic ? `✅ ${lic.plan}` : '❌ No active licence', inline: false },
    );
  if (lic) e.addFields(
    { name: 'Expires', value: ts(lic.expires_at), inline: true },
    { name: 'Time left', value: L.timeLeft(lic.expires_at), inline: true },
    { name: 'Key', value: `\`${lic.key}\``, inline: false },
    { name: 'Locked to PC', value: lic.hwid ? `\`${lic.hwid.slice(0, 16)}…\`` : 'Not yet (locks on first app launch)', inline: true },
  );
  if (sess) e.addFields({ name: 'Last seen in app', value: `${ts(sess.last_seen)}${sess.app_version ? ` · v${sess.app_version}` : ''}`, inline: true });
  return e;
}

async function log(client, e) {
  if (!LOG_CHANNEL_ID) return;
  try { const ch = await client.channels.fetch(LOG_CHANNEL_ID); if (ch && ch.isTextBased()) await ch.send({ embeds: [e] }); } catch (err) { console.warn('[bot] log channel:', err.message); }
}

async function syncRole(client, userId) {
  if (!PREMIUM_ROLE_ID || !GUILD_ID) return;
  try {
    const g = await client.guilds.fetch(GUILD_ID);
    const m = await g.members.fetch(userId).catch(() => null);
    if (!m) return;
    const has = m.roles.cache.has(PREMIUM_ROLE_ID), should = !!L.activeLicence(userId);
    if (should && !has) await m.roles.add(PREMIUM_ROLE_ID, 'VYRON licence active');
    if (!should && has) await m.roles.remove(PREMIUM_ROLE_ID, 'VYRON licence ended');
  } catch (err) { console.warn('[bot] role sync:', err.message); }
}

async function handle(i, client) {
  const name = i.commandName;
  if (ADMIN_CMDS.has(name) && !isStaff(i)) return i.reply({ content: 'Only VYRON staff can use this command.', flags: MessageFlags.Ephemeral });
  const by = i.user.id;
  const sub = i.options.getSubcommand(false);

  if (name === 'genkey') {
    const days = L.parseDuration(i.options.getString('duration'));
    const amount = i.options.getInteger('amount') || 1;
    const plan = i.options.getString('plan') || (days == null ? 'Lifetime' : 'Premium');
    const note = i.options.getString('note');
    const keys = L.createKeys({ count: amount, days, plan, note, by });
    const e = embed(`🔑 Generated ${amount} key${amount > 1 ? 's' : ''}`).addFields(
      { name: 'Duration', value: L.durationLabel(days), inline: true }, { name: 'Plan', value: plan, inline: true },
      ...(note ? [{ name: 'Note', value: note, inline: true }] : []));
    const files = [];
    if (amount <= 15) e.setDescription('```\n' + keys.join('\n') + '\n```\nThe timer starts when a key is redeemed.');
    else { e.setDescription('Keys are in the attached file. The timer starts when a key is redeemed.'); files.push(new AttachmentBuilder(Buffer.from(keys.join('\r\n')), { name: `vyron-keys-${Date.now()}.txt` })); }
    await i.reply({ embeds: [e], files, flags: MessageFlags.Ephemeral });
    return log(client, embed('Keys generated', GREY).setDescription(`<@${by}> generated **${amount}** × ${L.durationLabel(days)} ${plan}${note ? ` (${note})` : ''}`));
  }

  if (name === 'key') {
    if (sub === 'list') {
      const st = i.options.getString('status') || 'unused';
      const where = { unused: 'revoked = 0 AND redeemed_by IS NULL', used: 'revoked = 0 AND redeemed_by IS NOT NULL', revoked: 'revoked = 1', all: '1=1' }[st];
      const rows = q(`SELECT * FROM licences WHERE ${where} ORDER BY created_at DESC LIMIT 25`).all();
      const lines = rows.map((r) => `\`${r.key}\` · ${L.durationLabel(r.duration_days)}${r.redeemed_by ? ` · <@${r.redeemed_by}>` : ''}${r.revoked ? ' · revoked' : ''}`);
      return i.reply({ embeds: [embed(`Keys: ${st} (latest ${rows.length})`).setDescription(lines.join('\n') || 'None.')], flags: MessageFlags.Ephemeral });
    }
    const k = L.getKey(i.options.getString('key'));
    if (!k) return i.reply({ content: "That key doesn't exist.", flags: MessageFlags.Ephemeral });
    if (sub === 'revoke') {
      L.revokeKey(k.key, i.options.getString('reason'), by);
      if (k.redeemed_by) await syncRole(client, k.redeemed_by);
      await i.reply({ embeds: [embed('Key revoked').setDescription(`\`${k.key}\`${k.redeemed_by ? `\nIt was used by <@${k.redeemed_by}>, who has lost that access.` : ''}`)], flags: MessageFlags.Ephemeral });
      return log(client, embed('Key revoked', GREY).setDescription(`<@${by}> revoked \`${k.key}\`${k.redeemed_by ? ` (used by <@${k.redeemed_by}>)` : ''}`));
    }
    const e = embed('Key info', k.revoked ? GREY : GOLD).addFields(
      { name: 'Key', value: `\`${k.key}\`` },
      { name: 'Status', value: k.revoked ? `Revoked${k.revoked_reason ? ` (${k.revoked_reason})` : ''}` : k.redeemed_by ? 'Redeemed' : 'Unused', inline: true },
      { name: 'Duration', value: L.durationLabel(k.duration_days), inline: true }, { name: 'Plan', value: k.plan, inline: true },
      { name: 'Created', value: `${ts(k.created_at)}${k.created_by ? ` by <@${k.created_by}>` : ''}` });
    if (k.redeemed_by) e.addFields({ name: 'Redeemed by', value: `<@${k.redeemed_by}> ${ts(k.redeemed_at)}` }, { name: 'Expires', value: ts(k.expires_at), inline: true }, { name: 'Time left', value: L.timeLeft(k.expires_at), inline: true });
    if (k.note) e.addFields({ name: 'Note', value: k.note });
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
  }

  if (name === 'license') {
    const target = i.options.getUser('user');
    if (sub === 'info') return i.reply({ embeds: [licenceEmbed(target)], flags: MessageFlags.Ephemeral });
    if (sub === 'give') {
      const days = L.parseDuration(i.options.getString('duration'));
      if (!L.getUser(target.id)) L.upsertUser(target.id, target.globalName || target.username, target.avatar);
      const r = L.giveLicence(target.id, days, i.options.getString('plan') || (days == null ? 'Lifetime' : 'Premium'), by);
      if (!r.ok) return i.reply({ content: r.msg, flags: MessageFlags.Ephemeral });
      await syncRole(client, target.id);
      await i.reply({ embeds: [licenceEmbed(target, `✅ Gave ${L.durationLabel(days)} to ${target.username}`)], flags: MessageFlags.Ephemeral });
      target.send({ embeds: [embed('🎉 You now have VYRON Premium', GOLD).setDescription(`Expires: ${ts(r.expiresAt)}\nOpen VYRON and sign in with Discord to use it.`)] }).catch(() => {});
      return log(client, embed('Licence given', GREY).setDescription(`<@${by}> gave <@${target.id}> ${L.durationLabel(days)}`));
    }
    if (sub === 'remove') {
      const n = L.removeLicence(target.id, i.options.getString('reason'), by);
      await syncRole(client, target.id);
      await i.reply({ content: n ? `Removed access for <@${target.id}> (${n} licence${n > 1 ? 's' : ''} revoked).` : `<@${target.id}> had no licence to remove.`, flags: MessageFlags.Ephemeral });
      return n ? log(client, embed('Licence removed', GREY).setDescription(`<@${by}> removed <@${target.id}>${i.options.getString('reason') ? `: ${i.options.getString('reason')}` : ''}`)) : null;
    }
    if (sub === 'extend') {
      const days = L.parseDuration(i.options.getString('duration'));
      const r = L.extend(target.id, days, by);
      if (!r.ok) return i.reply({ content: r.msg, flags: MessageFlags.Ephemeral });
      await i.reply({ embeds: [licenceEmbed(target, `⏫ Extended by ${L.durationLabel(days)}`)], flags: MessageFlags.Ephemeral });
      return log(client, embed('Licence extended', GREY).setDescription(`<@${by}> extended <@${target.id}> by ${L.durationLabel(days)}`));
    }
    if (sub === 'resethwid') {
      L.resetHwid(target.id, by);
      await i.reply({ content: `HWID reset for <@${target.id}>. Their licence will lock to the next PC that opens VYRON.`, flags: MessageFlags.Ephemeral });
      return log(client, embed('HWID reset', GREY).setDescription(`<@${by}> reset HWID for <@${target.id}>`));
    }
  }

  if (name === 'user') {
    const target = i.options.getUser('user');
    if (sub === 'ban') {
      L.setBanned(target.id, true, i.options.getString('reason'), by);
      await syncRole(client, target.id);
      await i.reply({ content: `⛔ <@${target.id}> is banned from VYRON and signed out of the app.`, flags: MessageFlags.Ephemeral });
      return log(client, embed('User banned', GREY).setDescription(`<@${by}> banned <@${target.id}>${i.options.getString('reason') ? `: ${i.options.getString('reason')}` : ''}`));
    }
    L.setBanned(target.id, false, null, by);
    await syncRole(client, target.id);
    await i.reply({ content: `<@${target.id}> is unbanned.`, flags: MessageFlags.Ephemeral });
    return log(client, embed('User unbanned', GREY).setDescription(`<@${by}> unbanned <@${target.id}>`));
  }

  if (name === 'stats') {
    const s = L.stats();
    return i.reply({ embeds: [embed('📊 VYRON stats').addFields(
      { name: 'Registered accounts', value: String(s.users), inline: true }, { name: 'Active licences', value: String(s.active), inline: true },
      { name: 'Lifetime', value: String(s.lifetime), inline: true }, { name: 'Unused keys', value: String(s.unused), inline: true },
      { name: 'Banned', value: String(s.banned), inline: true })], flags: MessageFlags.Ephemeral });
  }

  if (name === 'audit') {
    const rows = q('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(i.options.getInteger('limit') || 15);
    const lines = rows.map((r) => `<t:${Math.floor(r.at / 1000)}:R> **${r.action}** ${r.actor ? `by <@${r.actor}>` : ''} ${r.target && /^\d{15,}$/.test(r.target) ? `→ <@${r.target}>` : r.target ? `→ ${r.target}` : ''}${r.detail ? ` · ${r.detail}` : ''}`);
    return i.reply({ embeds: [embed('Recent activity', GREY).setDescription(lines.join('\n').slice(0, 4000) || 'Nothing yet.')], flags: MessageFlags.Ephemeral });
  }

  if (name === 'redeem') {
    if (!L.getUser(i.user.id)) L.upsertUser(i.user.id, i.user.globalName || i.user.username, i.user.avatar);
    const r = L.redeem(i.user.id, i.options.getString('key'), null);
    if (!r.ok) return i.reply({ content: `❌ ${r.msg}`, flags: MessageFlags.Ephemeral });
    await syncRole(client, i.user.id);
    await i.reply({ embeds: [embed('🎉 Key redeemed', GOLD).setDescription(`You have **VYRON ${r.plan}**.\nExpires: ${ts(r.expiresAt)}\n\nOpen VYRON and sign in with this Discord account to use it.`)], flags: MessageFlags.Ephemeral });
    return log(client, embed('Key redeemed', GREY).setDescription(`<@${i.user.id}> redeemed a key from Discord`));
  }

  if (name === 'mylicense') return i.reply({ embeds: [licenceEmbed(i.user, 'Your VYRON licence')], flags: MessageFlags.Ephemeral });
}

function startBot() {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) { console.warn('[bot] DISCORD_BOT_TOKEN not set - bot not started (API still runs).'); return null; }
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.on('interactionCreate', async (i) => {
    try {
      if (i.isAutocomplete()) {
        const opts = ['1d', '3d', '7d', '14d', '30d', '3m', '6m', '1y', 'lifetime'];
        const typed = String(i.options.getFocused() || '').toLowerCase();
        return i.respond(opts.filter((o) => o.startsWith(typed) || !typed).map((o) => ({ name: o, value: o })));
      }
      if (i.isChatInputCommand()) await handle(i, client);
    } catch (err) {
      console.error('[bot]', err);
      const msg = { content: `⚠️ ${err.message || 'Something went wrong.'}`, flags: MessageFlags.Ephemeral };
      if (i.isRepliable()) (i.replied || i.deferred ? i.followUp(msg) : i.reply(msg)).catch(() => {});
    }
  });

  // remove the Premium role and DM people when licences run out
  const sweep = async () => {
    if (!PREMIUM_ROLE_ID) return;
    const ended = q('SELECT DISTINCT redeemed_by id FROM licences WHERE redeemed_by IS NOT NULL AND expires_at IS NOT NULL AND expires_at BETWEEN ? AND ?').all(now() - 11 * 60000, now());
    for (const r of ended) if (!L.activeLicence(r.id)) {
      await syncRole(client, r.id);
      client.users.fetch(r.id).then((u) => u.send({ embeds: [embed('Your VYRON Premium has expired', GREY).setDescription('Get a new key to keep using the advanced tweaks.')] })).catch(() => {});
    }
  };

  client.once('clientReady', () => {
    console.log(`[bot] Logged in as ${client.user.tag}`);
    setInterval(() => sweep().catch(() => {}), 10 * 60000);
  });
  client.login(token).catch((e) => console.error('[bot] login failed:', e.message));
  return client;
}

module.exports = { startBot, handle };
