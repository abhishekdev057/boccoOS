/** Bocco platform server — zero-dependency Node HTTP server with a tiny router. */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import { UPLOADS_DIR } from "./db.js";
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

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".pdf": "application/pdf", ".svg": "image/svg+xml", ".bin": "application/octet-stream",
};

// Seed on boot (idempotent — only fills empty tables).
await import("./seed.js");

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const pathName = decodeURIComponent(url.pathname);

  try {
    // Uploaded files (invoices, KYC, health reports) — OS users only.
    if (pathName.startsWith("/files/")) {
      const user = requireOs(req, res);
      if (!user) return;
      const name = path.basename(pathName); // strips any traversal
      const file = path.join(UPLOADS_DIR, name);
      if (!existsSync(file)) return notFound(res);
      res.writeHead(200, { "Content-Type": MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream" });
      createReadStream(file).pipe(res);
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
});

const PORT = Number(process.env.PORT ?? 3000);
server.listen(PORT, () => {
  console.log(`Bocco is running → http://localhost:${PORT}  (OS login: /os/login)`);
});
