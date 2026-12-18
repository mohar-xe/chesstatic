import { betterAuth } from "better-auth";

export type AuthEnv = {
  DB: D1Database;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
};

const DEV_SECRET = "chesstatic-local-development-secret-change-in-production-2026";

function isLocalUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const { hostname } = new URL(url);
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname.endsWith(".localhost");
  } catch {
    return false;
  }
}

/**
 * Better Auth on Cloudflare Workers + D1.
 * Better Auth auto-detects the D1 binding (prepare/exec/batch) and uses its
 * SQLite dialect without needing a separate Kysely/Drizzle driver.
 */
export function createAuth(env: AuthEnv, requestUrl?: string) {
  let requestOrigin: string | undefined;
  if (requestUrl) {
    try {
      requestOrigin = new URL(requestUrl).origin;
    } catch {
      requestOrigin = undefined;
    }
  }
  const secret =
    env.BETTER_AUTH_SECRET ||
    (isLocalUrl(env.BETTER_AUTH_URL) || isLocalUrl(requestOrigin) ? DEV_SECRET : undefined);

  return betterAuth({
    appName: "Chesstatic",
    database: env.DB,
    secret,
    baseURL: env.BETTER_AUTH_URL || requestOrigin,
    basePath: "/api/auth",
    trustedOrigins: (request) => {
      const origins = ["http://localhost:5173", "http://127.0.0.1:5173"];
      if (request) {
        try {
          origins.push(new URL(request.url).origin);
        } catch {
          // ignore malformed request URLs
        }
      }
      return origins;
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    user: {
      additionalFields: {
        bio: {
          type: "string",
          required: false,
          defaultValue: "",
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
