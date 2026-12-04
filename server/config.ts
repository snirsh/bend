export type Env = Readonly<Record<string, string | undefined>>;

export type AuthConfig = {
  /** WebAuthn relying party ID: the site's host name, e.g. `bend.example.com`. */
  readonly rpId: string;
  /** The site's origin, e.g. `https://bend.example.com`. POSTs must carry it as their Origin. */
  readonly origin: string;
  readonly sessionSecret: string;
  readonly setupToken: string;
};

export type Config = { readonly databaseUrl: string | null; readonly auth: AuthConfig | null };

const present = (value: string | undefined, minLength = 1): string | null => (value !== undefined && value.length >= minLength ? value : null);

/** Only http(s) URLs have a real origin; any other scheme's is the string "null", which `Origin: null` would match. */
const origin = (value: string | undefined): string | null => {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
};

/** Read per request, so a deploy without env still serves the static app and a 503 from the API. */
export const readConfig = (env: Env): Config => {
  const rpId = present(env.BEND_RP_ID);
  const siteOrigin = origin(env.BEND_ORIGIN);
  const sessionSecret = present(env.BEND_SESSION_SECRET, 32);
  const setupToken = present(env.BEND_SETUP_TOKEN, 16);
  return {
    databaseUrl: present(env.DATABASE_URL),
    auth: rpId && siteOrigin && sessionSecret && setupToken ? { rpId, origin: siteOrigin, sessionSecret, setupToken } : null,
  };
};
