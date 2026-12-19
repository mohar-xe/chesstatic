/** Registry of the Maia human-like bots available in Play mode. */

export type MaiaBotKind = 'base' | 'friend';

export type MaiaBotInfo = {
  id: string;
  name: string;
  kind: MaiaBotKind;
  tag: string;
  /** Optional title shown as a badge before the name, e.g. "GM". */
  title?: string;
  /** Rating shown in menus; "???" keeps it a mystery. */
  rating: number | '???';
  description: string;
  /** Optional avatar image under public/. */
  avatar?: string;
  /** JSON file under public/, containing the 128-float embedding + metadata. */
  file: string;
  temperature?: number;
};

export const MAIA_BOTS: readonly MaiaBotInfo[] = [
  {
    id: 'chesstatic-800',
    name: 'Chesstatic 800',
    kind: 'base',
    tag: 'House bot',
    rating: 800,
    description:
      'The shared house bot: Maia4All backbone conditioned on the Maia-2 <1100 embedding, about 800 strength.',
    file: 'bots/base-800.json',
    temperature: 1,
  },
  {
    id: 'rohit',
    name: 'Rohit',
    kind: 'friend',
    tag: 'Friend bot',
    title: 'GM',
    rating: '???',
    description:
      'Personal adapter fitted on Rohit’s recent rated Chess.com games with Maia4All-Prototype (PMN-initialized embedding).',
    avatar: 'bots/rohit.jpg',
    file: 'bots/rohit.json',
    temperature: 1,
  },
];

export type MaiaBotAdapter = {
  id: string;
  embedding: number[];
  temperature: number;
};

const adapterCache = new Map<string, MaiaBotAdapter>();

export function getMaiaBot(id: string | null | undefined): MaiaBotInfo {
  return MAIA_BOTS.find((bot) => bot.id === id) ?? MAIA_BOTS[0]!;
}

/** Display label for a bot rating; "???" stays hidden. */
export function botRatingLabel(bot: Pick<MaiaBotInfo, 'rating'>): string {
  return bot.rating === '???' ? '???' : `~${bot.rating} Elo`;
}

export async function loadBotAdapter(bot: MaiaBotInfo): Promise<MaiaBotAdapter> {
  const cached = adapterCache.get(bot.id);
  if (cached) return cached;
  const base = new URL(import.meta.env.BASE_URL || '/', window.location.origin);
  const response = await fetch(new URL(bot.file, base));
  if (!response.ok) {
    throw new Error(`Could not load bot “${bot.name}” (${response.status})`);
  }
  const payload = (await response.json()) as {
    embedding?: unknown;
    temperature?: unknown;
  };
  if (
    !Array.isArray(payload.embedding) ||
    payload.embedding.length !== 128 ||
    !payload.embedding.every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    throw new Error(`Bot “${bot.name}” has an invalid embedding file`);
  }
  const adapter: MaiaBotAdapter = {
    id: bot.id,
    embedding: payload.embedding as number[],
    temperature:
      typeof payload.temperature === 'number' ? payload.temperature : (bot.temperature ?? 1),
  };
  adapterCache.set(bot.id, adapter);
  return adapter;
}
