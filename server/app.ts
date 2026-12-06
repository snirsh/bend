import { readConfig, type AuthConfig, type Env } from "./config.ts";
import { open, readCookies, SESSION_COOKIE } from "./cookies.ts";
import type { Db, Row } from "./db.ts";
import { sessionHistory } from "./history.ts";
import { authStatus, isActive, loginOptions, loginVerify, logout, registerOptions, registerVerify } from "./passkeys.ts";
import { progress } from "./progress.ts";
import { spreadsheetHistory } from "./spreadsheet.ts";
import { syncSessions } from "./sync.ts";
import { answerQuestion, trainerFeed } from "./trainer.ts";

export type Deps = {
  readonly env: Env;
  readonly db: (url: string) => Db;
  readonly now: () => Date;
};

/** What a route answers. `handle` turns it into a JSON response. */
export type Reply = { readonly status: number; readonly body: unknown; readonly cookies?: readonly string[] };

/** A request to a provisioned server. `body` is the raw text of a POST and "" otherwise. */
export type Ctx = {
  readonly request: Request;
  readonly body: string;
  readonly cookies: ReadonlyMap<string, string>;
  readonly auth: AuthConfig;
  readonly db: Db;
  readonly now: Date;
};

export type SignedIn = Ctx & { readonly credentialId: string };

type Route =
  | { readonly access: "open"; readonly run: (deps: Deps) => Promise<Reply> }
  | { readonly access: "provisioned"; readonly run: (ctx: Ctx) => Promise<Reply> }
  | { readonly access: "signed-in"; readonly run: (ctx: SignedIn) => Promise<Reply> };

/** Vercel stops the function at 10 s (vercel.json), so health stops waiting on a stalled database well before. */
const HEALTH_DEADLINE_MS = 3_000;

/**
 * A DATABASE_URL for the owner or the trainer answers too, and would run the API with rights it must not have.
 * So health is ok only for bend_app, and only while no table lets it update, delete or truncate. UPDATE can be
 * granted on single columns, which the table-level check does not see.
 */
const HEALTH_SQL = `
  select current_user::text as role, exists (
    select 1 from pg_tables t, format('%I.%I', t.schemaname, t.tablename) as name
    where t.schemaname = 'public' and (has_table_privilege(name, 'UPDATE, DELETE, TRUNCATE') or has_any_column_privilege(name, 'UPDATE'))
  ) as rewrites`;

/** What is wrong with the connection's role, or null. Role names are not secret, so the log may carry them. */
const roleProblem = ({ role, rewrites }: Row): string | null => {
  if (role !== "bend_app") return `connected as ${JSON.stringify(role)}, not bend_app`;
  return rewrites === false ? null : "bend_app has a table it can update, delete or truncate";
};

const health = async ({ env, db }: Deps): Promise<Reply> => {
  const { databaseUrl } = readConfig(env);
  if (!databaseUrl) return { status: 200, body: { db: "unprovisioned" } };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no answer in time")), HEALTH_DEADLINE_MS);
  });
  try {
    const [row = {}] = await Promise.race([db(databaseUrl).query(HEALTH_SQL), deadline]);
    const problem = roleProblem(row);
    if (problem) console.error(`GET /api/health: ${problem}`);
    return { status: 200, body: { db: problem ? "error" : "ok" } };
  } catch {
    return { status: 200, body: { db: "error" } };
  } finally {
    clearTimeout(timer);
  }
};

const me = async ({ credentialId }: SignedIn): Promise<Reply> => ({ status: 200, body: { credentialId } });

const routes: Readonly<Record<string, Route>> = {
  "GET /api/health": { access: "open", run: health },
  "POST /api/auth/register/options": { access: "provisioned", run: registerOptions },
  "POST /api/auth/register/verify": { access: "provisioned", run: registerVerify },
  "POST /api/auth/login/options": { access: "provisioned", run: loginOptions },
  "POST /api/auth/login/verify": { access: "provisioned", run: loginVerify },
  "POST /api/auth/logout": { access: "provisioned", run: logout },
  "GET /api/auth/status": { access: "provisioned", run: authStatus },
  "GET /api/me": { access: "signed-in", run: me },
  "POST /api/sessions": { access: "signed-in", run: syncSessions },
  "GET /api/sessions": { access: "signed-in", run: sessionHistory },
  "GET /api/sessions/spreadsheet": { access: "signed-in", run: spreadsheetHistory },
  "GET /api/trainer/feed": { access: "signed-in", run: trainerFeed },
  "POST /api/trainer/answers": { access: "signed-in", run: answerQuestion },
  "GET /api/progress": { access: "signed-in", run: progress },
};

const NOT_PROVISIONED: Reply = { status: 503, body: { error: "not provisioned" } };
const SIGNED_OUT: Reply = { status: 401, body: { error: "not signed in" } };

const mediaType = (header: string | null): string => (header ?? "").split(";")[0]!.trim().toLowerCase();

const dispatch = async (route: Route, request: Request, deps: Deps): Promise<Reply> => {
  if (route.access === "open") return route.run(deps);
  const { databaseUrl, auth } = readConfig(deps.env);
  if (!databaseUrl || !auth) return NOT_PROVISIONED;
  // Cookies are SameSite=Strict already; the Origin and JSON checks stop a cross-site form post if that ever slips.
  if (request.method === "POST") {
    if (request.headers.get("origin") !== auth.origin) return { status: 403, body: { error: "wrong origin" } };
    if (mediaType(request.headers.get("content-type")) !== "application/json") return { status: 415, body: { error: "send application/json" } };
  }
  const ctx: Ctx = {
    request,
    body: request.method === "POST" ? await request.text() : "",
    cookies: readCookies(request.headers.get("cookie")),
    auth,
    db: deps.db(databaseUrl),
    now: deps.now(),
  };
  if (route.access === "provisioned") return route.run(ctx);
  const session = open(auth.sessionSecret, ctx.cookies.get(SESSION_COOKIE), "session", ctx.now);
  if (!session || !(await isActive(ctx.db, session.credentialId))) return SIGNED_OUT;
  return route.run({ ...ctx, credentialId: session.credentialId });
};

/** Database errors can quote row values, so the log keeps only the error's name and SQLSTATE. */
const errorName = (error: unknown): string => {
  if (!(error instanceof Error)) return typeof error;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? `${error.name} ${code}` : error.name;
};

const respond = ({ status, body, cookies = [] }: Reply): Response => {
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
};

export const handle = async (request: Request, deps: Deps): Promise<Response> => {
  const key = `${request.method} ${new URL(request.url).pathname}`;
  const route = routes[key];
  if (!route) return respond({ status: 404, body: { error: "not found" } });
  try {
    return respond(await dispatch(route, request, deps));
  } catch (error) {
    console.error(`${key} failed: ${errorName(error)}`);
    return respond({ status: 500, body: { error: "internal error" } });
  }
};
