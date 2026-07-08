/**
 * Bocco platform server — a tiny router over Node's http module. Vercel's
 * Node.js "server" framework detects the createServer()+listen() call below
 * at build time and wraps that Server instance as a single serverless
 * function (no separate api/ handler file needed); the same file also runs
 * as a normal persistent server locally, in Docker, and on Render.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { ensureSchema, readUpload } from "./db.js";
import { requireOs } from "./auth.js";
import { notFound, send } from "./util.js";
import { publicRoutes } from "./routes-public.js";
import { osCoreRoutes } from "./routes-os-core.js";
import { osInventoryRoutes } from "./routes-os-inventory.js";
import { osAccountsRoutes } from "./routes-os-accounts.js";
import { osMenuRoutes } from "./routes-os-menu.js";
import { osPeopleRoutes } from "./routes-os-people.js";

export type Handler = (
  req: IncomingMessage,
  res: ServerResponse,
  params: string[],
  url: URL,
) => void | Promise<void>;
export type Route = [method: string, pattern: RegExp, handler: Handler];

const routes: Route[] = [
  ...publicRoutes,
  ...osCoreRoutes,
  ...osInventoryRoutes,
  ...osAccountsRoutes,
  ...osMenuRoutes,
  ...osPeopleRoutes,
];

// Schema + seed run once per process (idempotent either way).
let booted: Promise<void> | null = null;
function boot(): Promise<void> {
  if (!booted) {
    booted = (async () => {
      await ensureSchema();
      await import("./seed.js");
    })().catch((e) => {
      booted = null; // let the next request retry instead of failing forever
      throw e;
    });
  }
  return booted;
}

export async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const pathName = decodeURIComponent(url.pathname);

  try {
    await boot();

    // Uploaded files (invoices, KYC, health reports) — OS users only.
    if (pathName.startsWith("/files/")) {
      const user = await requireOs(req, res);
      if (!user) return;
      const name = path.basename(pathName); // strips any traversal
      const file = await readUpload(name);
      if (!file) return notFound(res);
      res.writeHead(200, { "Content-Type": file.contentType || "application/octet-stream" });
      res.end(file.data);
      return;
    }

    for (const [method, pattern, handler] of routes) {
      if (req.method !== method) continue;
      const m = pattern.exec(pathName);
      if (!m) continue;
      await handler(req, res, m.slice(1), url);
      return;
    }
    notFound(res);
  } catch (err) {
    console.error(`[error] ${req.method} ${pathName}:`, err);
    if (!res.headersSent) {
      send(res, 500, `<h1>Something went wrong</h1><p>${String(err instanceof Error ? err.message : err)}</p><p><a href="/">Home</a></p>`);
    } else {
      res.end();
    }
  }
}

const server = createServer((req, res) => {
  void handleRequest(req, res);
});
const PORT = Number(process.env.PORT ?? 3000);
server.listen(PORT, () => {
  console.log(`Bocco is running → http://localhost:${PORT}  (OS login: /os/login)`);
});

// Vercel's Node.js runtime wraps a module's default export as the per-request
// handler for the Serverless Function it builds from this file.
export default handleRequest;
