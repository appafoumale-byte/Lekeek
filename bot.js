require('dotenv').config();
const fs = require('fs');
const path = require('path');
const http = require('http');
const {
  Client,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  InteractionContextType,
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  RoleSelectMenuBuilder,
  UserSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  AttachmentBuilder,
  AuditLogEvent,
} = require('discord.js');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const PREFIX = '+';
const DB_FILE = path.join(__dirname, 'data.json');
const CREATOR_IDS = ['1566562373437751546', '1100148721859170406', '1585300363030962248'];
const URL_REGEX = /(https?:\/\/[^\s<>]+|discord(?:\.gg|app\.com\/invite)\/[^\s<>]+)/gi;

const DEFAULT_EMOJIS = {
  goat: { id: '1585298704867393566', name: 'IMG_1060', fallback: '🐐' },
  goated: { id: '1585298703109984357', name: 'IMG_1062', fallback: '🔥' },
  crown: { id: '1585298701457563748', name: 'IMG_1063', fallback: '👑' },
  verify_green: { id: '1585298699125268532', name: 'IMG_1064', fallback: '✅' },
  shield_blue: { id: '1585298697254608907', name: 'IMG_1065', fallback: '🛡️' },
  check_blue: { id: '1585298695811895508', name: 'IMG_1066', fallback: '☑️' },
  avatar_badge: { id: '1585298693802696886', name: 'IMG_1067', fallback: '🪪' },
};

// ---------------- JSON STORE ----------------
function defaultGuildConfig(guildId) {
  return {
    guildId,
    emojis: structuredClone(DEFAULT_EMOJIS),
    bypassUsers: [...CREATOR_IDS],
    bypassRoles: [],
    channels: {
      suggestions: '1585300363030962248',
      suggestionArchive: null,
      modLogs: null,
      protectionLogs: null,
      welcome: null,
    },
    roles: {
      staff: [],
      suggestionApprovers: [],
      derankProtected: [],
    },
    suggestions: {
      votes: {},
    },
    moderation: {
      warns: {},
      derankBackup: {},
    },
    protection: {
      antiPingTargets: ['1100148721859170406', '625375232311558166'],
      antiPingEnabled: true,
      antiLinksEnabled: true,
      antiLinkMuteMs: 3 * 60 * 60 * 1000,
      antiRaidEnabled: true,
      antiRaidThreshold: 6,
      antiRaidWindowMs: 15000,
      antiNukeEnabled: true,
      antiNukeThreshold: 3,
      lockdownActive: false,
    },
  };
}

function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    const init = { guilds: {} };
    fs.writeFileSync(DB_FILE, JSON.stringify(init, null, 2), 'utf8');
    return init;
  }
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    const init = { guilds: {} };
    fs.writeFileSync(DB_FILE, JSON.stringify(init, null, 2), 'utf8');
    return init;
  }
}

function saveDB(data) {
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

function getGuildConfig(guildId) {
  const db = loadDB();
  if (!db.guilds[guildId]) {
    db.guilds[guildId] = defaultGuildConfig(guildId);
    saveDB(db);
  }
  const base = defaultGuildConfig(guildId);
  const cur = db.guilds[guildId];
  return {
    ...base,
    ...cur,
    emojis: { ...base.emojis, ...(cur.emojis || {}) },
    channels: { ...base.channels, ...(cur.channels || {}) },
    roles: { ...base.roles, ...(cur.roles || {}) },
    suggestions: { ...base.suggestions, ...(cur.suggestions || {}) },
    moderation: { ...base.moderation, ...(cur.moderation || {}) },
    protection: { ...base.protection, ...(cur.protection || {}) },
    bypassUsers: Array.from(new Set([...CREATOR_IDS, ...(cur.bypassUsers || [])])),
  };
}

function updateGuildConfig(guildId, mutator) {
  const db = loadDB();
  const next = mutator(getGuildConfig(guildId));
  next.bypassUsers = Array.from(new Set([...CREATOR_IDS, ...(next.bypassUsers || [])]));
  db.guilds[guildId] = next;
  saveDB(db);
  return next;
}

// ---------------- PERMS & EMOJIS ----------------
const isCreator = (id) => CREATOR_IDS.includes(id);

function isBypassed(member, config) {
  if (!member) return false;
  if (isCreator(member.id) || member.guild?.ownerId === member.id) return true;
  if ((config.bypassUsers || []).includes(member.id)) return true;
  if ((config.bypassRoles || []).some((r) => member.roles?.cache?.has(r))) return true;
  return false;
}

const isAdmin = (member) =>
  Boolean(member && (isCreator(member.id) || member.permissions.has(PermissionFlagsBits.Administrator)));

function isModerator(member, config) {
  if (!member) return false;
  if (isAdmin(member)) return true;
  if (member.permissions.has(PermissionFlagsBits.ModerateMembers)) return true;
  if (member.permissions.has(PermissionFlagsBits.ManageMessages)) return true;
  return (config.roles.staff || []).some((r) => member.roles?.cache?.has(r));
}

function canApproveSuggestions(member, config) {
  if (!member) return false;
  if (isAdmin(member)) return true;
  return (config.roles.suggestionApprovers || []).some((r) => member.roles?.cache?.has(r));
}

function canDeleteSuggestions(member, config) {
  if (!member) return false;
  if (canApproveSuggestions(member, config)) return true;
  if (member.permissions.has(PermissionFlagsBits.ManageMessages)) return true;
  return (config.roles.staff || []).some((r) => member.roles?.cache?.has(r));
}

function canModerateTarget(executor, target, guild) {
  if (!target) return true;
  if (isCreator(target.id) || target.id === guild.ownerId) return false;
  if (isCreator(executor.id) || executor.id === guild.ownerId) return true;
  return executor.roles.highest.position > target.roles.highest.position;
}

function buttonEmoji(client, config, key) {
  const entry = config?.emojis?.[key];
  if (!entry) return undefined;
  const custom = client?.emojis?.cache?.get(entry.id);
  if (custom) return { id: custom.id, name: custom.name };
  if (entry.id && entry.name) return { id: entry.id, name: entry.name };
  return entry.fallback || undefined;
}

// ---------------- CANVAS ----------------
async function createWelcomeCard(member) {
  const canvas = createCanvas(900, 280);
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 900, 280);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(0.5, '#1e1b4b');
  grad.addColorStop(1, '#090d16');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 900, 280);

  const avatar = await loadImage(member.user.displayAvatarURL({ extension: 'png', size: 256 }));
  ctx.save();
  ctx.beginPath();
  ctx.arc(150, 140, 82, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(avatar, 68, 58, 164, 164);
  ctx.restore();

  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 24px sans-serif';
  ctx.fillText('PORTAL - BIENVENUE', 265, 92);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 44px sans-serif';
  ctx.fillText(member.user.username.slice(0, 22), 265, 148);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '24px sans-serif';
  ctx.fillText(`Membre #${member.guild.memberCount} sur ${member.guild.name.slice(0, 28)}`, 265, 198);

  return canvas.toBuffer('image/png');
}

async function createModCaseCard(user, warnsCount, guildName) {
  const canvas = createCanvas(800, 220);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#111827';
  ctx.fillRect(0, 0, 800, 220);

  const avatar = await loadImage(user.displayAvatarURL({ extension: 'png', size: 128 }));
  ctx.save();
  ctx.beginPath();
  ctx.arc(110, 110, 58, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(avatar, 52, 52, 116, 116);
  ctx.restore();

  ctx.fillStyle = '#f87171';
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('CASIER JUDICIAIRE', 200, 72);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 34px sans-serif';
  ctx.fillText(user.tag.slice(0, 26), 200, 118);

  ctx.fillStyle = '#e5e7eb';
  ctx.font = '22px sans-serif';
  ctx.fillText(`Warns : ${warnsCount} | Serveur : ${guildName.slice(0, 24)}`, 200, 162);

  return canvas.toBuffer('image/png');
}

// ---------------- COMMANDS ----------------
const COMMANDS = [
  new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Configurer salons, roles, permissions, emojis et suggestions')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild),
  new SlashCommandBuilder()
    .setName('moderation')
    .setDescription('Menu unique de moderation')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setContexts(InteractionContextType.Guild),
  new SlashCommandBuilder()
    .setName('protection')
    .setDescription('Gerer la protection temps reel')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild),
  new SlashCommandBuilder()
    .setName('suggestion')
    .setDescription('Proposer une suggestion')
    .setContexts(InteractionContextType.Guild),
  new SlashCommandBuilder()
    .setName('help')
    .setDescription('Afficher l aide interactive du bot')
    .setContexts(InteractionContextType.Guild),
].map((c) => c.toJSON());

async function deployCommands() {
  if (!process.env.DISCORD_TOKEN || !process.env.CLIENT_ID) {
    throw new Error('DISCORD_TOKEN ou CLIENT_ID manquant.');
  }
  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  if (process.env.GUILD_ID) {
    await rest.put(Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID), { body: COMMANDS });
    console.log('Commandes deployees sur la guilde.');
  } else {
    await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: COMMANDS });
    console.log('Commandes globales deployees.');
  }
}

// ---------------- EMBEDS & MENUS (SANS EMOJI DANS LES EMBEDS) ----------------
function buildSetupPanel(config) {
  const embed = new EmbedBuilder()
    .setColor(0x3b82f6)
    .setTitle('Assistant de Configuration')
    .setDescription(
      [
        `Suggestions : <#${config.channels.suggestions}>`,
        `Logs Moderation : ${config.channels.modLogs ? `<#${config.channels.modLogs}>` : 'Non defini'}`,
        `Logs Protection : ${config.channels.protectionLogs ? `<#${config.channels.protectionLogs}>` : 'Non defini'}`,
        `Bienvenue Canvas : ${config.channels.welcome ? `<#${config.channels.welcome}>` : 'Non defini'}`,
      ].join('\n')
    );
  const menu = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('setup_module_select')
      .setPlaceholder('Choisir un module...')
      .addOptions([
        { label: 'Suggestions', value: 'suggestions' },
        { label: 'Moderation', value: 'moderation' },
        { label: 'Protection', value: 'protection' },
        { label: 'Bienvenue Canvas', value: 'welcome' },
        { label: 'Emojis IDs', value: 'emojis' },
      ])
  );
  return { embeds: [embed], components: [menu] };
}

function buildModerationPanel() {
  const embed = new EmbedBuilder()
    .setColor(0xef4444)
    .setTitle('Panel de Moderation')
    .setDescription('Choisis une action dans le menu deroulant.');
  const row = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('mod_action_select')
      .setPlaceholder('Action...')
      .addOptions([
        { label: 'Ban', value: 'ban' },
        { label: 'Kick', value: 'kick' },
        { label: 'Derank', value: 'derank' },
        { label: 'Rerank', value: 'rerank' },
        { label: 'Timeout 1h', value: 'timeout' },
        { label: 'Untimeout', value: 'untimeout' },
        { label: 'Warn', value: 'warn' },
        { label: 'Casier Canvas', value: 'case' },
        { label: 'Clear 50', value: 'clear' },
        { label: 'Lock / Unlock', value: 'lock' },
      ])
  );
  return { embeds: [embed], components: [row] };
}

function buildProtectionPanel(config) {
  const p = config.protection;
  const embed = new EmbedBuilder()
    .setColor(0x0ea5e9)
    .setTitle('Centre de Protection')
    .setDescription(
      [
        `Anti-Ping : ${p.antiPingEnabled ? 'ON' : 'OFF'}`,
        `Anti-Liens (3h) : ${p.antiLinksEnabled ? 'ON' : 'OFF'}`,
        `Anti-Raid : ${p.antiRaidEnabled ? 'ON' : 'OFF'}`,
        `Anti-Nuke : ${p.antiNukeEnabled ? 'ON' : 'OFF'}`,
        `Lockdown : ${p.lockdownActive ? 'ACTIF' : 'INACTIF'}`,
      ].join('\n')
    );
  const row = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('prot_toggle_select')
      .setPlaceholder('Toggle...')
      .addOptions([
        { label: 'Anti-Ping', value: 'antiPingEnabled' },
        { label: 'Anti-Liens', value: 'antiLinksEnabled' },
        { label: 'Anti-Raid', value: 'antiRaidEnabled' },
        { label: 'Anti-Nuke', value: 'antiNukeEnabled' },
        { label: 'Lockdown', value: 'lockdownActive' },
      ])
  );
  return { embeds: [embed], components: [row] };
}

function buildSuggestionEmbed(data, authorTag) {
  let color = 0x6366f1;
  let statusText = 'En attente';
  if (data.status === 'approved') {
    color = 0x22c55e;
    statusText = 'Approuvee';
  } else if (data.status === 'rejected') {
    color = 0xef4444;
    statusText = 'Refusee';
  }

  return new EmbedBuilder()
    .setColor(color)
    .setTitle(`Suggestion : ${data.title}`)
    .setDescription(data.description)
    .addFields(
      { name: 'Categorie', value: data.category || 'General', inline: true },
      { name: 'Statut', value: statusText, inline: true },
      {
        name: 'Votes',
        value: `Pour : ${data.up.length} | Contre : ${data.down.length} | Neutre : ${data.neutral.length}`,
        inline: true,
      },
      ...(data.decisionReason ? [{ name: 'Motif decision', value: data.decisionReason, inline: false }] : [])
    )
    .setFooter({ text: `Propose par ${authorTag}` })
    .setTimestamp();
}

function buildSuggestionRows(client, config, messageId, disabled = false) {
  const check = buttonEmoji(client, config, 'check_blue');
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`sugg_vote_up_${messageId}`).setLabel('Pour').setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`sugg_vote_down_${messageId}`).setLabel('Contre').setStyle(ButtonStyle.Danger).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`sugg_vote_neutral_${messageId}`).setLabel('Neutre').setStyle(ButtonStyle.Secondary).setDisabled(disabled)
  );
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`sugg_approve_${messageId}`).setLabel('Approuver').setEmoji(check).setStyle(ButtonStyle.Primary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`sugg_reject_${messageId}`).setLabel('Refuser').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`sugg_delete_${messageId}`).setLabel('Supprimer').setStyle(ButtonStyle.Danger).setDisabled(disabled)
  );
  return [row1, row2];
}

function buildHelpEmbed(section, config) {
  const base = new EmbedBuilder().setColor(0x6366f1).setTimestamp();

  if (section === 'suggestions') {
    return base.setTitle('Aide - Suggestions').setDescription(
      [
        `Commandes : ${PREFIX}suggestion Titre | Description | Categorie  ou  /suggestion`,
        `Salon configure : <#${config.channels.suggestions}>`,
        'Votes : Pour, Contre, Neutre (mis a jour en direct)',
        'Gestion : Suppression par les moderateurs, Approbation / Refus par les admins',
      ].join('\n')
    );
  }

  if (section === 'moderation') {
    return base.setTitle('Aide - Moderation').setDescription(
      [
        `Commandes : ${PREFIX}moderation  ou  /moderation`,
        'Actions : Ban, Kick, Derank (avec sauvegarde), Rerank, Timeout 1h, Untimeout, Warn, Casier Canvas, Clear 50, Lock / Unlock',
        'Securite : verification hierarchique et createurs proteges',
      ].join('\n')
    );
  }

  if (section === 'protection') {
    const p = config.protection;
    return base.setTitle('Aide - Protection').setDescription(
      [
        `Commandes : ${PREFIX}protection  ou  /protection`,
        `Anti-Ping : ${p.antiPingEnabled ? 'ON' : 'OFF'} (1100148721859170406, 625375232311558166)`,
        `Anti-Liens : ${p.antiLinksEnabled ? 'ON' : 'OFF'} (mute 3h, exceptions serveur actuel, bot et createurs)`,
        `Anti-Raid : ${p.antiRaidEnabled ? 'ON' : 'OFF'} (ban definitif)`,
        `Anti-Nuke : ${p.antiNukeEnabled ? 'ON' : 'OFF'}`,
        `Lockdown : ${p.lockdownActive ? 'ACTIF' : 'INACTIF'}`,
      ].join('\n')
    );
  }

  if (section === 'setup') {
    return base.setTitle('Aide - Setup').setDescription(
      [
        `Commandes : ${PREFIX}setup  ou  /setup (Admins uniquement)`,
        'Reglages : salons suggestions, logs moderation, logs protection, bienvenue Canvas, roles staff/approbateurs/bypass et IDs emojis',
      ].join('\n')
    );
  }

  return base.setTitle('Aide - Menu Principal').setDescription(
    [
      `Prefixe : ${PREFIX} (ex: ${PREFIX}help, ${PREFIX}setup, ${PREFIX}moderation, ${PREFIX}protection, ${PREFIX}suggestion)`,
      'Slash commands aussi actives : /help, /suggestion, /setup, /moderation, /protection.',
      'Utilise le menu deroulant ci-dessous pour consulter chaque module.',
    ].join('\n')
  );
}

function buildHelpMenu(selected = 'home') {
  const options = [
    { label: 'Accueil', value: 'home', description: 'Vue generale du bot' },
    { label: 'Suggestions', value: 'suggestions', description: 'Votes et gestion staff' },
    { label: 'Moderation', value: 'moderation', description: 'Sanctions et outils' },
    { label: 'Protection', value: 'protection', description: 'Anti-ping, anti-liens, anti-raid' },
    { label: 'Setup', value: 'setup', description: 'Configuration salons et roles' },
  ].map((opt) => ({ ...opt, default: opt.value === selected }));

  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId('help_section_select').setPlaceholder('Choisir une categorie...').addOptions(options)
  );
}

// ---------------- DEPLOY ONLY MODE ----------------
if (process.env.DEPLOY === 'true') {
  deployCommands()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
  return;
}

// ---------------- CLIENT & EVENTS ----------------
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration,
  ],
  partials: [Partials.Channel, Partials.Message],
});

const recentJoins = new Map();
const antiNukeMap = new Map();

async function logProtection(guild, config, title, description) {
  const chId = config.channels.protectionLogs || config.channels.modLogs;
  if (!chId) return;
  const ch = await guild.channels.fetch(chId).catch(() => null);
  if (ch?.isTextBased()) {
    await ch
      .send({
        embeds: [new EmbedBuilder().setColor(0xdc2626).setTitle(title).setDescription(description).setTimestamp()],
      })
      .catch(() => {});
  }
}

client.once('clientReady', async () => {
  console.log(`Connecte en tant que ${client.user.tag}`);
  if (process.env.AUTO_DEPLOY !== 'false') {
    await deployCommands().catch((err) => console.error('Auto-deploy erreur:', err));
  }
});

client.on('guildMemberAdd', async (member) => {
  const config = getGuildConfig(member.guild.id);
  const p = config.protection;

  if (p.antiRaidEnabled && !isBypassed(member, config)) {
    const now = Date.now();
    const list = (recentJoins.get(member.guild.id) || []).filter((t) => now - t < p.antiRaidWindowMs);
    list.push(now);
    recentJoins.set(member.guild.id, list);

    if (list.length >= p.antiRaidThreshold) {
      await member.ban({ reason: 'Anti-Raid automatique (ban definitif)' }).catch(() => {});
      await logProtection(member.guild, config, 'Anti-Raid', `Ban definitif de <@${member.id}>.`);
      return;
    }
  }

  if (config.channels.welcome) {
    const ch = await member.guild.channels.fetch(config.channels.welcome).catch(() => null);
    if (ch?.isTextBased()) {
      const buf = await createWelcomeCard(member).catch(() => null);
      if (buf) {
        await ch
          .send({
            content: `Bienvenue <@${member.id}>`,
            files: [new AttachmentBuilder(buf, { name: 'bienvenue.png' })],
          })
          .catch(() => {});
      }
    }
  }
});

client.on('messageCreate', async (message) => {
  if (!message.guild || message.author.bot) return;
  const config = getGuildConfig(message.guild.id);
  const member = message.member || (await message.guild.members.fetch(message.author.id).catch(() => null));

  // --- PROTECTIONS ---
  if (!isBypassed(member, config)) {
    if (config.protection.antiPingEnabled) {
      const pinged = message.mentions.users.some((u) => (config.protection.antiPingTargets || []).includes(u.id));
      if (pinged) {
        await message.delete().catch(() => {});
        await logProtection(
          message.guild,
          config,
          'Anti-Ping',
          `Message supprime de <@${message.author.id}> dans <#${message.channel.id}>.`
        );
        return;
      }
    }

    if (config.protection.antiLinksEnabled) {
      const matches = message.content.match(URL_REGEX);
      if (matches && matches.length > 0) {
        const botOk =
          message.mentions.users.has(client.user.id) || matches.some((u) => u.toLowerCase().includes(client.user.id));

        const invites = await message.guild.invites.fetch().catch(() => null);
        const codes = new Set();
        if (message.guild.vanityURLCode) codes.add(message.guild.vanityURLCode.toLowerCase());
        if (invites) invites.forEach((inv) => codes.add(inv.code.toLowerCase()));

        const guildOk = matches.every((raw) => {
          const lower = raw.toLowerCase();
          if (lower.includes(client.user.id)) return true;
          for (const c of codes) {
            if (lower.includes(`/invite/${c}`) || lower.endsWith(`/${c}`)) return true;
          }
          return false;
        });

        if (!botOk && !guildOk) {
          await message.delete().catch(() => {});
          if (member?.moderatable) {
            await member.timeout(config.protection.antiLinkMuteMs || 3 * 60 * 60 * 1000, 'Anti-Liens (3h)').catch(() => {});
          }
          await logProtection(
            message.guild,
            config,
            'Anti-Liens (Mute 3h)',
            `Lien supprime et mute 3h pour <@${message.author.id}>.`
          );
          return;
        }
      }
    }
  }

  // --- COMMANDES PREFIX (+) ---
  if (!message.content.startsWith(PREFIX)) return;
  const raw = message.content.slice(PREFIX.length).trim();
  if (!raw) return;

  const [cmdName, ...args] = raw.split(/\s+/);
  const cmd = cmdName.toLowerCase();

  try {
    if (cmd === 'help') {
      return await message.reply({
        embeds: [buildHelpEmbed('home', config)],
        components: [buildHelpMenu('home')],
      });
    }

    if (cmd === 'setup') {
      if (!isAdmin(member)) return await message.reply('Admin requis.');
      return await message.reply(buildSetupPanel(config));
    }

    if (cmd === 'moderation') {
      if (!isModerator(member, config)) return await message.reply('Moderation requise.');
      return await message.reply(buildModerationPanel());
    }

    if (cmd === 'protection') {
      if (!isAdmin(member)) return await message.reply('Admin requis.');
      return await message.reply(buildProtectionPanel(config));
    }

    if (cmd === 'suggestion') {
      const text = args.join(' ').trim();
      if (!text) return await message.reply(`Usage : \`${PREFIX}suggestion Titre | Description | Categorie\``);
      const [title, description, category] = text.split('|').map((s) => s?.trim());
      const data = {
        up: [],
        down: [],
        neutral: [],
        authorId: message.author.id,
        authorTag: message.author.tag,
        title: (title || 'Suggestion').slice(0, 100),
        description: (description || title || 'Aucune description').slice(0, 1500),
        category: (category || 'General').slice(0, 40),
        status: 'pending',
      };
      const ch = await message.guild.channels.fetch(config.channels.suggestions).catch(() => null);
      if (!ch?.isTextBased()) return await message.reply('Salon suggestions introuvable.');
      const msg = await ch.send({ embeds: [buildSuggestionEmbed(data, message.author.tag)] });
      updateGuildConfig(message.guild.id, (c) => {
        c.suggestions.votes[msg.id] = data;
        return c;
      });
      await msg.edit({ components: buildSuggestionRows(client, config, msg.id, false) });
      return await message.reply('Suggestion publiee.');
    }
  } catch (err) {
    console.error(err);
    await message.reply('Erreur.').catch(() => {});
  }
});

async function handleAntiNuke(guild, type) {
  const config = getGuildConfig(guild.id);
  if (!config.protection.antiNukeEnabled) return;
  const logs = await guild.fetchAuditLogs({ type, limit: 1 }).catch(() => null);
  const entry = logs?.entries.first();
  if (!entry?.executor || entry.executor.bot || entry.executor.id === guild.ownerId || isCreator(entry.executor.id)) return;

  const key = `${guild.id}:${entry.executor.id}:${type}`;
  const now = Date.now();
  const list = (antiNukeMap.get(key) || []).filter((t) => now - t < 60000);
  list.push(now);
  antiNukeMap.set(key, list);

  if (list.length >= config.protection.antiNukeThreshold) {
    const m = await guild.members.fetch(entry.executor.id).catch(() => null);
    if (m?.bannable) await m.ban({ reason: 'Anti-Nuke automatique' }).catch(() => {});
  }
}

client.on('guildBanAdd', (ban) => handleAntiNuke(ban.guild, AuditLogEvent.MemberBanAdd));
client.on('channelDelete', (ch) => ch.guild && handleAntiNuke(ch.guild, AuditLogEvent.ChannelDelete));

client.on('interactionCreate', async (interaction) => {
  try {
    if (!interaction.guildId) return;
    const config = getGuildConfig(interaction.guildId);

    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'help') {
        return interaction.reply({
          embeds: [buildHelpEmbed('home', config)],
          components: [buildHelpMenu('home')],
          ephemeral: true,
        });
      }

      if (interaction.commandName === 'setup') {
        if (!isAdmin(interaction.member)) return interaction.reply({ content: 'Admin requis.', ephemeral: true });
        return interaction.reply({ ...buildSetupPanel(config), ephemeral: true });
      }

      if (interaction.commandName === 'moderation') {
        if (!isModerator(interaction.member, config)) return interaction.reply({ content: 'Moderation requise.', ephemeral: true });
        return interaction.reply({ ...buildModerationPanel(), ephemeral: true });
      }

      if (interaction.commandName === 'protection') {
        if (!isAdmin(interaction.member)) return interaction.reply({ content: 'Admin requis.', ephemeral: true });
        return interaction.reply({ ...buildProtectionPanel(config), ephemeral: true });
      }

      if (interaction.commandName === 'suggestion') {
        const modal = new ModalBuilder().setCustomId('suggestion_create_modal').setTitle('Nouvelle Suggestion');
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('sugg_title').setLabel('Titre').setStyle(TextInputStyle.Short).setRequired(true)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('sugg_desc').setLabel('Description').setStyle(TextInputStyle.Paragraph).setRequired(true)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('sugg_category').setLabel('Categorie').setStyle(TextInputStyle.Short).setRequired(false)
          )
        );
        return interaction.showModal(modal);
      }
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'help_section_select') {
      const section = interaction.values[0];
      return interaction.update({
        embeds: [buildHelpEmbed(section, config)],
        components: [buildHelpMenu(section)],
      });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'setup_module_select') {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: 'Admin requis.', ephemeral: true });
      const v = interaction.values[0];
      if (v === 'emojis') {
        const modal = new ModalBuilder().setCustomId('setup_emojis_modal').setTitle('IDs Emojis');
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('e_goat').setLabel('goat').setStyle(TextInputStyle.Short).setValue(config.emojis.goat.id)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('e_goated').setLabel('goated').setStyle(TextInputStyle.Short).setValue(config.emojis.goated.id)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('e_shield').setLabel('shield_blue').setStyle(TextInputStyle.Short).setValue(config.emojis.shield_blue.id)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('e_verify').setLabel('verify_green').setStyle(TextInputStyle.Short).setValue(config.emojis.verify_green.id)
          )
        );
        return interaction.showModal(modal);
      }
      const chMap = { suggestions: 'suggestions', moderation: 'modLogs', protection: 'protectionLogs', welcome: 'welcome' };
      const roleMap = { suggestions: 'setup_role_sugg_approvers', moderation: 'setup_role_staff', protection: 'setup_role_bypass' };
      const rows = [
        new ActionRowBuilder().addComponents(
          new ChannelSelectMenuBuilder()
            .setCustomId(`setup_ch_${chMap[v]}`)
            .setPlaceholder('Choisir le salon')
            .setChannelTypes(ChannelType.GuildText)
        ),
      ];
      if (roleMap[v]) {
        rows.push(
          new ActionRowBuilder().addComponents(
            new RoleSelectMenuBuilder().setCustomId(roleMap[v]).setPlaceholder('Choisir les roles').setMinValues(0).setMaxValues(10)
          )
        );
      }
      return interaction.update({ content: `Setup ${v} :`, embeds: [], components: rows });
    }

    if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('setup_ch_')) {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: 'Admin requis.', ephemeral: true });
      const key = interaction.customId.replace('setup_ch_', '');
      updateGuildConfig(interaction.guildId, (c) => {
        c.channels[key] = interaction.values[0];
        return c;
      });
      return interaction.update({ content: `Salon ${key} enregistre.`, components: [] });
    }

    if (interaction.isRoleSelectMenu() && interaction.customId.startsWith('setup_role_')) {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: 'Admin requis.', ephemeral: true });
      const roles = interaction.values;
      updateGuildConfig(interaction.guildId, (c) => {
        if (interaction.customId === 'setup_role_sugg_approvers') c.roles.suggestionApprovers = roles;
        if (interaction.customId === 'setup_role_staff') c.roles.staff = roles;
        if (interaction.customId === 'setup_role_bypass') c.bypassRoles = roles;
        return c;
      });
      return interaction.update({ content: `Roles enregistres (${roles.length}).`, components: [] });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'prot_toggle_select') {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: 'Admin requis.', ephemeral: true });
      const key = interaction.values[0];
      let next = false;
      updateGuildConfig(interaction.guildId, (c) => {
        c.protection[key] = !c.protection[key];
        next = c.protection[key];
        return c;
      });
      if (key === 'lockdownActive') {
        const everyone = interaction.guild.roles.everyone;
        for (const [, ch] of interaction.guild.channels.cache) {
          if (ch.isTextBased() && ch.permissionOverwrites) {
            await ch.permissionOverwrites.edit(everyone, { SendMessages: !next }).catch(() => {});
          }
        }
      }
      return interaction.update({ content: `${key} : ${next ? 'ON' : 'OFF'}`, components: [] });
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'mod_action_select') {
      if (!isModerator(interaction.member, config)) return interaction.reply({ content: 'Moderation requise.', ephemeral: true });
      const action = interaction.values[0];
      if (action === 'clear') {
        const del = await interaction.channel.bulkDelete(50, true).catch(() => null);
        return interaction.update({ content: `${del ? del.size : 0} messages supprimes.`, components: [] });
      }
      if (action === 'lock') {
        const everyone = interaction.guild.roles.everyone;
        const cur = interaction.channel.permissionsFor(everyone)?.has(PermissionFlagsBits.SendMessages);
        await interaction.channel.permissionOverwrites.edit(everyone, { SendMessages: !cur });
        return interaction.update({ content: !cur ? 'Salon deverrouille.' : 'Salon verrouille.', components: [] });
      }
      const row = new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder().setCustomId(`mod_target_${action}`).setPlaceholder('Cible...')
      );
      return interaction.update({ content: `Action ${action} :`, components: [row] });
    }

    if (interaction.isUserSelectMenu() && interaction.customId.startsWith('mod_target_')) {
      if (!isModerator(interaction.member, config)) return interaction.reply({ content: 'Moderation requise.', ephemeral: true });
      const action = interaction.customId.replace('mod_target_', '');
      const targetId = interaction.values[0];
      const member = await interaction.guild.members.fetch(targetId).catch(() => null);
      if (member && !canModerateTarget(interaction.member, member, interaction.guild)) {
        return interaction.update({ content: 'Cible protegee.', components: [] });
      }
      if (action === 'case') {
        const warns = (config.moderation.warns[targetId] || []).length;
        const buf = await createModCaseCard(member?.user || interaction.user, warns, interaction.guild.name);
        return interaction.update({
          content: 'Casier :',
          files: [new AttachmentBuilder(buf, { name: 'casier.png' })],
          components: [],
        });
      }
      if (action === 'derank' && member) {
        const removable = member.roles.cache.filter((r) => r.id !== interaction.guild.id && r.editable);
        updateGuildConfig(interaction.guildId, (c) => {
          c.moderation.derankBackup[targetId] = removable.map((r) => r.id);
          return c;
        });
        await member.roles.remove(removable, 'Derank');
        return interaction.update({ content: `Derank effectue (${removable.size} roles).`, components: [] });
      }
      if (action === 'rerank' && member) {
        await member.roles.set(config.moderation.derankBackup[targetId] || [], 'Rerank').catch(() => {});
        return interaction.update({ content: 'Roles restaures.', components: [] });
      }
      const modal = new ModalBuilder().setCustomId(`mod_reason_${action}_${targetId}`).setTitle(`Motif ${action}`);
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('reason').setLabel('Raison').setStyle(TextInputStyle.Paragraph).setRequired(false)
        )
      );
      return interaction.showModal(modal);
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId === 'setup_emojis_modal') {
        if (!isAdmin(interaction.member)) return interaction.reply({ content: 'Admin requis.', ephemeral: true });
        updateGuildConfig(interaction.guildId, (c) => {
          c.emojis.goat.id = interaction.fields.getTextInputValue('e_goat').trim();
          c.emojis.goated.id = interaction.fields.getTextInputValue('e_goated').trim();
          c.emojis.shield_blue.id = interaction.fields.getTextInputValue('e_shield').trim();
          c.emojis.verify_green.id = interaction.fields.getTextInputValue('e_verify').trim();
          return c;
        });
        return interaction.reply({ content: 'Emojis mis a jour.', ephemeral: true });
      }

      if (interaction.customId === 'suggestion_create_modal') {
        const data = {
          up: [],
          down: [],
          neutral: [],
          authorId: interaction.user.id,
          authorTag: interaction.user.tag,
          title: interaction.fields.getTextInputValue('sugg_title'),
          description: interaction.fields.getTextInputValue('sugg_desc'),
          category: interaction.fields.getTextInputValue('sugg_category') || 'General',
          status: 'pending',
        };
        const ch = await interaction.guild.channels.fetch(config.channels.suggestions).catch(() => null);
        if (!ch?.isTextBased()) return interaction.reply({ content: 'Salon suggestions introuvable.', ephemeral: true });
        const msg = await ch.send({ embeds: [buildSuggestionEmbed(data, interaction.user.tag)] });
        updateGuildConfig(interaction.guildId, (c) => {
          c.suggestions.votes[msg.id] = data;
          return c;
        });
        await msg.edit({ components: buildSuggestionRows(client, config, msg.id, false) });
        return interaction.reply({ content: 'Suggestion publiee.', ephemeral: true });
      }

      if (interaction.customId.startsWith('mod_reason_')) {
        if (!isModerator(interaction.member, config)) return interaction.reply({ content: 'Moderation requise.', ephemeral: true });
        const [, , action, targetId] = interaction.customId.split('_');
        const reason = interaction.fields.getTextInputValue('reason') || 'Aucune raison';
        const member = await interaction.guild.members.fetch(targetId).catch(() => null);
        if (action === 'ban') await interaction.guild.members.ban(targetId, { reason });
        else if (action === 'kick' && member) await member.kick(reason);
        else if (action === 'timeout' && member) await member.timeout(60 * 60 * 1000, reason);
        else if (action === 'untimeout' && member) await member.timeout(null, reason);
        else if (action === 'warn') {
          updateGuildConfig(interaction.guildId, (c) => {
            c.moderation.warns[targetId] = c.moderation.warns[targetId] || [];
            c.moderation.warns[targetId].push({ reason, by: interaction.user.id, date: new Date().toISOString() });
            return c;
          });
        }
        return interaction.reply({ content: `Action ${action} effectuee.`, ephemeral: true });
      }

      if (interaction.customId.startsWith('sugg_dec_')) {
        if (!canApproveSuggestions(interaction.member, config)) {
          return interaction.reply({ content: 'Admin requis.', ephemeral: true });
        }
        const [, , decision, messageId] = interaction.customId.split('_');
        const reason = interaction.fields.getTextInputValue('reason') || 'Decision staff';
        const data = config.suggestions.votes[messageId];
        if (!data) return interaction.reply({ content: 'Introuvable.', ephemeral: true });
        data.status = decision;
        data.decisionReason = reason;
        updateGuildConfig(interaction.guildId, (c) => {
          c.suggestions.votes[messageId] = data;
          return c;
        });
        const ch = await interaction.guild.channels.fetch(config.channels.suggestions).catch(() => null);
        const msg = ch ? await ch.messages.fetch(messageId).catch(() => null) : null;
        if (msg) {
          await msg.edit({
            embeds: [buildSuggestionEmbed(data, data.authorTag)],
            components: buildSuggestionRows(client, config, messageId, true),
          });
        }
        return interaction.reply({ content: `Suggestion ${decision}.`, ephemeral: true });
      }
    }

    if (interaction.isButton() && interaction.customId.startsWith('sugg_')) {
      const parts = interaction.customId.split('_');
      const kind = parts[1];
      const action = parts[2];
      const messageId = parts.slice(3).join('_');
      const data = config.suggestions.votes[messageId];
      if (!data) return interaction.reply({ content: 'Introuvable.', ephemeral: true });

      if (kind === 'vote') {
        const uid = interaction.user.id;
        data.up = data.up.filter((id) => id !== uid);
        data.down = data.down.filter((id) => id !== uid);
        data.neutral = data.neutral.filter((id) => id !== uid);
        data[action].push(uid);
        updateGuildConfig(interaction.guildId, (c) => {
          c.suggestions.votes[messageId] = data;
          return c;
        });
        await interaction.message.edit({ embeds: [buildSuggestionEmbed(data, data.authorTag)] });
        return interaction.reply({ content: 'Vote enregistre.', ephemeral: true });
      }

      if (action === 'delete') {
        if (!canDeleteSuggestions(interaction.member, config)) {
          return interaction.reply({ content: 'Permission insuffisante.', ephemeral: true });
        }
        await interaction.message.delete().catch(() => {});
        return interaction.reply({ content: 'Suggestion supprimee.', ephemeral: true });
      }

      if (action === 'approve' || action === 'reject') {
        if (!canApproveSuggestions(interaction.member, config)) {
          return interaction.reply({ content: 'Admin requis.', ephemeral: true });
        }
        const modal = new ModalBuilder().setCustomId(`sugg_dec_${action}_${messageId}`).setTitle('Motif');
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('reason').setLabel('Motif').setStyle(TextInputStyle.Paragraph).setRequired(false)
          )
        );
        return interaction.showModal(modal);
      }
    }
  } catch (err) {
    console.error(err);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: 'Erreur.', ephemeral: true }).catch(() => {});
    }
  }
});

// ---------------- HTTP POUR RENDER WEB SERVICE ----------------
const PORT = process.env.PORT || 3000;
http
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('OK');
  })
  .listen(PORT, '0.0.0.0', () => {
    console.log(`HTTP actif sur le port ${PORT}`);
  });

client.login(process.env.DISCORD_TOKEN);
