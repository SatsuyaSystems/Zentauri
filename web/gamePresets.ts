export const games = {
  java: {
    title: 'Minecraft Java',
    image: 'itzg/minecraft-server',
    tag: 'stable',
    port: 25565,
    protocol: 'tcp',
    path: '/data',
    slug: 'minecraft',
    description: 'Vanilla, Paper, Purpur, Fabric, Forge or NeoForge',
    memory: 4,
    players: 10,
    maxPlayers: 1000,
  },
  bedrock: {
    title: 'Minecraft Bedrock',
    image: 'itzg/minecraft-bedrock-server',
    tag: 'latest',
    port: 19132,
    protocol: 'tcp',
    path: '/data',
    slug: 'bedrock',
    description: 'Bedrock Dedicated Server',
    memory: 2,
    players: 10,
    maxPlayers: 16,
  },
  factorio: {
    title: 'Factorio',
    image: 'factoriotools/factorio',
    tag: 'stable',
    port: 34197,
    protocol: 'udp',
    path: '/factorio',
    slug: 'factorio',
    description: 'Base game or Space Age',
    memory: 2,
    players: 10,
    maxPlayers: 1000,
  },
  valheim: {
    title: 'Valheim',
    image: 'ghcr.io/community-valheim-tools/valheim-server',
    tag: 'latest',
    port: 2456,
    protocol: 'udp',
    path: '/config',
    slug: 'valheim',
    description: 'Steam worlds with automatic backups',
    memory: 4,
    players: 10,
    maxPlayers: 10,
  },
  terraria: {
    title: 'Terraria',
    image: 'passivelemon/terraria-docker',
    tag: 'terraria-latest',
    port: 7777,
    protocol: 'tcp',
    path: '/opt/terraria/config',
    slug: 'terraria',
    description: 'Classic, Expert, Master or Journey',
    memory: 2,
    players: 8,
    maxPlayers: 255,
  },
  satisfactory: {
    title: 'Satisfactory',
    image: 'robtme/satisfactory-server',
    tag: 'latest',
    port: 7777,
    protocol: 'tcp',
    path: '/config',
    slug: 'satisfactory',
    description: 'Stable or Experimental branch',
    memory: 8,
    players: 4,
    maxPlayers: 64,
  },
  palworld: {
    title: 'Palworld',
    image: 'thijsvanloef/palworld-server-docker',
    tag: 'latest',
    port: 8211,
    protocol: 'udp',
    path: '/palworld',
    slug: 'palworld',
    description: 'Custom progression and survival rules',
    memory: 16,
    players: 16,
    maxPlayers: 32,
  },
} as const
export type Game = keyof typeof games
export const gameKeys = Object.keys(games) as Game[]
export const javaServers = ['Vanilla', 'Paper', 'Purpur', 'Fabric', 'Forge', 'NeoForge']
export const runtimes = ['stable', 'java25', 'java21', 'java17', 'java8']
export const modes = ['Survival', 'Creative', 'Adventure']
export const difficulties = ['Peaceful', 'Easy', 'Normal', 'Hard']
export const valheimPresets = [
  'Keep current',
  'Normal',
  'Casual',
  'Easy',
  'Hard',
  'Hardcore',
  'Immersive',
  'Hammer',
]
export const terrariaModes = ['Classic', 'Expert', 'Master', 'Journey']
export const worldSizes = ['Small', 'Medium', 'Large']
export const languages = ['en-US', 'de-DE', 'it-IT', 'fr-FR', 'es-ES', 'ru-RU', 'zh-Hans', 'pt-BR', 'pl-PL']
export const deathPenalties = {
  None: 'Keep everything',
  Item: 'Drop inventory',
  ItemAndEquipment: 'Drop inventory and equipment',
  All: 'Drop all items and Pals',
}
export const rates = {
  xpRate: { label: 'Experience', env: 'EXP_RATE' },
  catchRate: { label: 'Capture chance', env: 'PAL_CAPTURE_RATE' },
  daySpeed: { label: 'Day speed', env: 'DAYTIME_SPEEDRATE' },
  nightSpeed: { label: 'Night speed', env: 'NIGHTTIME_SPEEDRATE' },
  gatherRate: { label: 'Resource yield', env: 'COLLECTION_DROP_RATE' },
  workSpeed: { label: 'Work speed', env: 'WORK_SPEED_RATE' },
} as const
export const rateKeys = Object.keys(rates) as (keyof typeof rates)[]
export const multipliers = ['0.25', '0.5', '0.75', '1', '1.5', '2', '3', '5']
