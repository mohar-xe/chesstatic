import type { AuthEnv } from './auth';
import type { Matchmaker } from './lobby';
import type { GameRoom } from './room';

export type Bindings = AuthEnv & {
  ASSETS: Fetcher;
  STATS_TOKEN?: string;
  GAME_ROOM: DurableObjectNamespace<GameRoom>;
  MATCHMAKER: DurableObjectNamespace<Matchmaker>;
};
