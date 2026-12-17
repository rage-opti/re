// Slash command definitions. Admin commands are hidden from members who lack Manage Server
// (and also checked at run time against STAFF_ROLE_ID if you set one).
const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');

const ADMIN = PermissionFlagsBits.ManageGuild;
const dur = (o, req = true) => o.setName('duration').setDescription('e.g. 1d, 7d, 30d, 3m, 1y or lifetime').setRequired(req)
  .setAutocomplete(true);

const commands = [
  new SlashCommandBuilder().setName('genkey').setDescription('Generate VYRON licence keys').setDefaultMemberPermissions(ADMIN)
    .addStringOption(dur)
    .addIntegerOption((o) => o.setName('amount').setDescription('How many keys (1-100)').setMinValue(1).setMaxValue(100))
    .addStringOption((o) => o.setName('plan').setDescription('Plan name shown in the app').addChoices({ name: 'Premium', value: 'Premium' }, { name: 'Lifetime', value: 'Lifetime' }))
    .addStringOption((o) => o.setName('note').setDescription('Note for yourself, e.g. order number')),

  new SlashCommandBuilder().setName('key').setDescription('Look up or revoke a key').setDefaultMemberPermissions(ADMIN)
    .addSubcommand((s) => s.setName('info').setDescription('Show details of a key').addStringOption((o) => o.setName('key').setDescription('VYRON-XXXX-XXXX-XXXX-XXXX').setRequired(true)))
    .addSubcommand((s) => s.setName('revoke').setDescription('Revoke a key (unused or in use)')
      .addStringOption((o) => o.setName('key').setDescription('The key').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Why')))
    .addSubcommand((s) => s.setName('list').setDescription('List recent keys')
      .addStringOption((o) => o.setName('status').setDescription('Which keys').addChoices({ name: 'Unused', value: 'unused' }, { name: 'Used', value: 'used' }, { name: 'Revoked', value: 'revoked' }, { name: 'All', value: 'all' }))),

  new SlashCommandBuilder().setName('license').setDescription('Manage a member\'s licence').setDefaultMemberPermissions(ADMIN)
    .addSubcommand((s) => s.setName('info').setDescription('How long their licence lasts, their PC and account')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)))
    .addSubcommand((s) => s.setName('give').setDescription('Give Premium directly (no key needed)')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)).addStringOption(dur)
      .addStringOption((o) => o.setName('plan').setDescription('Plan name').addChoices({ name: 'Premium', value: 'Premium' }, { name: 'Lifetime', value: 'Lifetime' })))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove their access')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Why')))
    .addSubcommand((s) => s.setName('extend').setDescription('Add time to their licence')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)).addStringOption(dur))
    .addSubcommand((s) => s.setName('resethwid').setDescription('Let them move their licence to a new PC')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))),

  new SlashCommandBuilder().setName('user').setDescription('Ban or unban accounts').setDefaultMemberPermissions(ADMIN)
    .addSubcommand((s) => s.setName('ban').setDescription('Ban from VYRON (signs them out everywhere)')
      .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Why')))
    .addSubcommand((s) => s.setName('unban').setDescription('Lift a ban').addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))),

  new SlashCommandBuilder().setName('stats').setDescription('VYRON user and licence numbers').setDefaultMemberPermissions(ADMIN),
  new SlashCommandBuilder().setName('audit').setDescription('Recent admin and licence activity').setDefaultMemberPermissions(ADMIN)
    .addIntegerOption((o) => o.setName('limit').setDescription('How many (max 25)').setMinValue(1).setMaxValue(25)),

  // ---- everyone ----
  new SlashCommandBuilder().setName('redeem').setDescription('Redeem a VYRON licence key to your account')
    .addStringOption((o) => o.setName('key').setDescription('VYRON-XXXX-XXXX-XXXX-XXXX').setRequired(true)),
  new SlashCommandBuilder().setName('mylicense').setDescription('See your VYRON licence and how long is left'),
];

module.exports = { commands: commands.map((c) => c.toJSON()) };
