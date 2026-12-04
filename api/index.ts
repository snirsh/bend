import type { IncomingMessage, ServerResponse } from "node:http";
import { handle } from "../server/app.ts";
import { neonDb } from "../server/db.ts";
import { toRequest, writeResponse } from "../server/node.ts";

/** Vercel rewrites every /api/* path here (vercel.json); `handle` routes on the original path. */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const response = await handle(await toRequest(req), { env: process.env, db: neonDb, now: () => new Date() });
  await writeResponse(res, response);
}
