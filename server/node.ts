import type { IncomingMessage, ServerResponse } from "node:http";

/** Vercel's Node runtime may read and parse the body before the handler runs, leaving the stream empty. */
type VercelRequest = IncomingMessage & { readonly body?: unknown };

const readBody = async (req: VercelRequest): Promise<Buffer> => {
  if ("body" in req) {
    try {
      const { body } = req;
      if (body !== undefined) return Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    } catch {
      // Vercel's body getter throws on malformed JSON; an empty body gets the route's own 400.
      return Buffer.alloc(0);
    }
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
};

export const toRequest = async (req: VercelRequest): Promise<Request> => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(name, v);
  }
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", `https://${req.headers.host ?? "localhost"}`);
  // vercel.json rewrites /api/:path* to the one function, and Vercel adds the name it matched (path=sessions/spreadsheet) to the
  // query. No route takes it, and the two that check their query (GET /api/sessions and /api/sessions/spreadsheet) answered 400.
  const route = url.pathname.replace(/^\/api\//, "");
  if (url.searchParams.getAll("path").includes(route)) url.searchParams.delete("path", route);
  return new Request(url.href, { method, headers, ...(method === "GET" || method === "HEAD" ? {} : { body: new Uint8Array(await readBody(req)) }) });
};

export const writeResponse = async (res: ServerResponse, response: Response): Promise<void> => {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie") res.setHeader(name, value);
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) res.setHeader("Set-Cookie", cookies);
  res.end(Buffer.from(await response.arrayBuffer()));
};
