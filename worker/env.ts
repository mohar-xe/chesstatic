import type { AuthEnv } from './auth';
import type { Matchmaker } from './lobby';
import type { InferenceLimiter } from './limiter';
import type { GameRoom } from './room';

export type InferenceEnv = {
  /** Public origin of the STB tunnel gateway. Unset disables server inference. */
  STB_GATEWAY_URL?: string;
  /** Bearer token sent to the STB gateway (Worker secret, never in the client). */
  STB_GATEWAY_KEY?: string;
  /** Optional Cloudflare Access service token for the tunnel hostname. */
  STB_ACCESS_CLIENT_ID?: string;
  STB_ACCESS_CLIENT_SECRET?: string;
  /** Service binding to the stb-gateway Worker (same account, bypasses error 1042). */
  STB_GATEWAY?: Fetcher;
  /** Optional comma-separated extra allowed browser origins. */
  ALLOWED_ORIGINS?: string;
  /** Timeout/rate-limit overrides (strings from vars or numbers in tests). */
  STB_VOICE_TIMEOUT_MS?: string | number;
  STB_BOT_TIMEOUT_MS?: string | number;
  STB_VOICE_RATE_PER_MIN?: string | number;
  STB_VOICE_BURST?: string | number;
  STB_BOT_RATE_PER_MIN?: string | number;
  STB_BOT_BURST?: string | number;
  STB_GLOBAL_VOICE_RATE_PER_MIN?: string | number;
  STB_GLOBAL_VOICE_BURST?: string | number;
  STB_GLOBAL_BOT_RATE_PER_MIN?: string | number;
  STB_GLOBAL_BOT_BURST?: string | number;
  INFERENCE_LIMITER: DurableObjectNamespace<InferenceLimiter>;
};

export type Bindings = AuthEnv &
  InferenceEnv & {
    ASSETS: Fetcher;
    STATS_TOKEN?: string;
    GAME_ROOM: DurableObjectNamespace<GameRoom>;
    MATCHMAKER: DurableObjectNamespace<Matchmaker>;
  };
