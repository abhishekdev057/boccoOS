/** Shared helpers: HTML rendering, brand layout, CSV + multipart parsing, formatting. */
import type { IncomingMessage, ServerResponse } from "node:http";

// ── Escaping & templating ───────────────────────────────────────────
export function esc(v: unknown): string {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Tagged template: interpolations are escaped unless wrapped in raw(). */
export class Raw {
  constructor(public readonly s: string) {}
}
export function raw(s: string) {
  return new Raw(s);
}
export function h(strings: TemplateStringsArray, ...vals: unknown[]): string {
  let out = "";
  strings.forEach((str, i) => {
    out += str;
    if (i < vals.length) {
      const v = vals[i];
      if (v instanceof Raw) out += v.s;
      else if (Array.isArray(v)) out += v.map((x) => (x instanceof Raw ? x.s : esc(x))).join("");
      else out += esc(v);
    }
  });
  return out;
}

// ── Formatting ──────────────────────────────────────────────────────
export const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
export function money(n: unknown): string {
  const v = Number(n ?? 0);
  return "₹" + inr.format(v);
}
export function today(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}
export function thisMonth(): string {
  return today().slice(0, 7);
}
export function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// ── Request body parsing ────────────────────────────────────────────
export async function readBody(req: IncomingMessage, limit = 25 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("Request body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const body = await readBody(req, 5 * 1024 * 1024);
  return new URLSearchParams(body.toString("utf8"));
}

export interface UploadedFile {
  field: string;
  filename: string;
  contentType: string;
  data: Buffer;
}
export interface MultipartResult {
  fields: URLSearchParams;
  files: UploadedFile[];
}

/** Minimal, binary-safe multipart/form-data parser (no dependencies). */
export async function readMultipart(req: IncomingMessage): Promise<MultipartResult> {
  const ct = req.headers["content-type"] ?? "";
  const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(ct);
  if (!m) throw new Error("Not a multipart request");
  const boundary = Buffer.from("--" + (m[1] ?? m[2]).trim());
  const body = await readBody(req);

  const fields = new URLSearchParams();
  const files: UploadedFile[] = [];
  let pos = body.indexOf(boundary);
  while (pos !== -1) {
    const next = body.indexOf(boundary, pos + boundary.length);
    if (next === -1) break;
    // part = [pos+boundary+CRLF ... next-CRLF]
    let part = body.subarray(pos + boundary.length + 2, next - 2);
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd !== -1) {
      const header = part.subarray(0, headerEnd).toString("utf8");
      const data = part.subarray(headerEnd + 4);
      const nameM = /name="([^"]*)"/.exec(header);
      const fileM = /filename="([^"]*)"/.exec(header);
      const typeM = /content-type:\s*([^\r\n]+)/i.exec(header);
      const name = nameM ? nameM[1] : "";
      if (fileM && fileM[1]) {
        files.push({ field: name, filename: fileM[1], contentType: typeM ? typeM[1].trim() : "application/octet-stream", data: Buffer.from(data) });
      } else if (name) {
        fields.append(name, data.toString("utf8"));
      }
    }
    pos = next;
  }
  return { fields, files };
}

// ── CSV parsing (quotes, commas, CRLF) ──────────────────────────────
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else cell += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  return rows;
}

// ── Responses ───────────────────────────────────────────────────────
export function send(res: ServerResponse, status: number, body: string, type = "text/html; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type });
  res.end(body);
}
export function redirect(res: ServerResponse, to: string) {
  res.writeHead(303, { Location: to });
  res.end();
}
export function notFound(res: ServerResponse) {
  send(res, 404, publicLayout("Page not found", h`<section class="section"><h1>Lost in the fruit aisle</h1><p>That page doesn't exist. <a href="/">Back to Bocco</a>.</p></section>`));
}

// ── Brand tokens & base CSS ────────────────────────────────────────
// From the Bocco brand kit: Primary #8D263C (60%), Secondary #FD5B57 (30%),
// Accent #FEB03D (10%, small emphasis only), White #FFFFFF, Soft Gray #F7F5F5.
// Headings: Poppins (sentence case). Body/UI: Inter, tabular numerals for prices.
export const BASE_CSS = /* css */ `
:root {
  --maroon: #8D263C; --coral: #FD5B57; --amber: #FEB03D;
  --white: #FFFFFF; --gray: #F7F5F5;
  --ink: #2d1219; --muted: #7c5f66; --line: #eadfe0;
  --good: #1f7a4d; --warn: #b0620e; --bad: #ab2430;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--gray); color: var(--ink);
  font-family: "Inter", "Roboto", "Segoe UI", "Helvetica Neue", sans-serif;
  font-size: 15.5px; line-height: 1.6;
}
h1, h2, h3, h4 { font-family: "Poppins", "Segoe UI", "Roboto", "Helvetica Neue", sans-serif; color: var(--maroon); line-height: 1.2; margin: 0 0 .4em; font-weight: 600; }
h1 { font-size: 32px; } h2 { font-size: 23px; margin-top: 1.2em; } h3 { font-size: 17.5px; }
a { color: var(--coral); text-decoration: none; }
a:hover { text-decoration: underline; }
p { margin: .5em 0; }
.num, td.r, .money { font-variant-numeric: tabular-nums; }
td.r { text-align: right; }
table { border-collapse: collapse; width: 100%; background: var(--white); font-size: 14.5px; }
th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .07em; color: var(--muted); padding: 10px 12px; border-bottom: 2px solid var(--line); }
th.r { text-align: right; }
td { padding: 9px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
.tablewrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; background: var(--white); margin: 14px 0; }
.card { background: var(--white); border: 1px solid var(--line); border-radius: 14px; padding: 18px 20px; }
.cards { display: grid; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); margin: 14px 0; }
.stat { background: var(--white); border: 1px solid var(--line); border-radius: 14px; padding: 14px 18px; }
.stat .label { font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); }
.stat .value { font-family: "Poppins", sans-serif; font-size: 26px; font-weight: 600; color: var(--maroon); font-variant-numeric: tabular-nums; }
.stat .sub { font-size: 12.5px; color: var(--muted); }
.btn { display: inline-block; background: var(--coral); color: #fff; border: none; border-radius: 10px; padding: 9px 18px; font: 600 14.5px "Inter", sans-serif; cursor: pointer; }
.btn:hover { filter: brightness(.96); text-decoration: none; }
.btn.secondary { background: var(--white); color: var(--maroon); border: 1.5px solid var(--maroon); }
.btn.small { padding: 5px 12px; font-size: 13px; border-radius: 8px; }
input, select, textarea { font: 14.5px "Inter", sans-serif; padding: 8px 10px; border: 1px solid #d9c8cb; border-radius: 8px; background: #fff; color: var(--ink); width: 100%; }
input:focus, select:focus, textarea:focus, .btn:focus { outline: 2px solid var(--coral); outline-offset: 1px; }
label { font-size: 13px; font-weight: 600; color: var(--maroon); display: block; margin-bottom: 3px; }
form.grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); align-items: end; }
form.grid .full { grid-column: 1 / -1; }
.pill { display: inline-block; font-size: 12px; font-weight: 600; border-radius: 999px; padding: 2px 10px; background: var(--gray); color: var(--muted); }
.pill.good { background: #e2f3ea; color: var(--good); }
.pill.warn { background: #fdeeda; color: var(--warn); }
.pill.bad { background: #fbe3e5; color: var(--bad); }
.flash { border-left: 4px solid var(--amber); background: var(--white); border-radius: 0 10px 10px 0; padding: 10px 16px; margin: 12px 0; }
.muted { color: var(--muted); font-size: 13.5px; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`;

const FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Poppins:wght@500;600;700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">`;

export function logoSvg(size = 34): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true"><path d="M30 18 Q52 26 74 16 Q70 34 48 33 Q34 31 30 18Z" fill="var(--amber)"/><path d="M14 36 Q50 52 88 34 Q82 62 48 60 Q22 57 14 36Z" fill="var(--coral)"/><path d="M12 62 Q50 80 90 60 Q80 94 46 92 Q20 88 12 62Z" fill="var(--maroon)"/></svg>`;
}

// ── Public site layout ─────────────────────────────────────────────
export function publicLayout(title: string, content: string, activeNav = ""): string {
  const nav = [
    ["/", "Home"],
    ["/menu", "Menu"],
    ["/golden-pass", "Golden Pass"],
    ["/account", "My account"],
  ]
    .map(
      ([href, label]) =>
        `<a href="${href}" ${activeNav === href ? 'style="color:var(--amber)"' : ""}>${label}</a>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · bocco</title>${FONTS}<style>${BASE_CSS}
.site-header { background: var(--maroon); }
.site-header .in { max-width: 1080px; margin: 0 auto; display: flex; align-items: center; gap: 26px; padding: 14px 22px; }
.site-header .brand { display: flex; align-items: center; gap: 10px; font-family: "Poppins", sans-serif; font-weight: 700; font-size: 22px; color: #fff; }
.site-header nav { margin-left: auto; display: flex; gap: 22px; flex-wrap: wrap; }
.site-header nav a { color: #fff; font-weight: 500; font-size: 14.5px; }
.section { max-width: 1080px; margin: 0 auto; padding: 34px 22px; }
.hero { background: var(--maroon); color: #fff; }
.hero .section { padding: 64px 22px 70px; }
.hero h1 { color: #fff; font-size: clamp(32px, 5.5vw, 52px); max-width: 20ch; }
.hero p { color: #f6dfe2; font-size: 18px; max-width: 52ch; }
.site-footer { background: var(--maroon); color: #e9c7cd; margin-top: 60px; }
.site-footer .in { max-width: 1080px; margin: 0 auto; padding: 34px 22px; display: flex; flex-wrap: wrap; gap: 24px; justify-content: space-between; font-size: 14px; }
.site-footer a { color: #e9c7cd; }
.site-footer .staff { opacity: .65; font-size: 12.5px; }
</style></head><body>
<header class="site-header"><div class="in"><a class="brand" href="/">${logoSvg(30)} bocco</a><nav>${nav}</nav></div></header>
<main>${content}</main>
<footer class="site-footer"><div class="in">
  <div>${logoSvg(26)} <strong style="font-family:Poppins">bocco</strong> · 100% natural · cold pressed · nutrition packed<br><span class="muted" style="color:#d5a9b1">Instagram: @bocco.fresh</span></div>
  <div class="staff">© bocco · <a href="/os/login">Staff login</a></div>
</div></footer>
</body></html>`;
}

// ── OS layout ───────────────────────────────────────────────────────
export interface OsNavUser { id: number; name: string; role: string }
export function osLayout(title: string, content: string, user: OsNavUser, active = ""): string {
  const items: Array<[string, string, string?]> = [
    ["/os", "Dashboard"],
    ["/os/orders", "Orders"],
    ["/os/inventory", "Inventory"],
    ["/os/accounts", "Accounts", "ADMIN"],
    ["/os/menu", "Menu & recipes"],
    ["/os/sops", "SOPs & checklists"],
    ["/os/staff", "Staff", "ADMIN"],
    ["/os/compliance", "Compliance", "ADMIN"],
    ["/os/pass", "Golden Pass"],
    ["/os/cameras", "CCTV"],
    ["/os/settings", "Settings", "ADMIN"],
  ];
  const nav = items
    .filter(([, , need]) => !need || user.role === need)
    .map(([href, label]) => `<a href="${href}" class="${active === href ? "on" : ""}">${label}</a>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Bocco OS</title>${FONTS}<style>${BASE_CSS}
.os { display: flex; min-height: 100vh; }
.side { width: 218px; flex: none; background: var(--maroon); color: #fff; padding: 18px 0; display: flex; flex-direction: column; }
.side .brand { display: flex; align-items: center; gap: 9px; font-family: Poppins, sans-serif; font-weight: 700; font-size: 19px; color: #fff; padding: 4px 18px 16px; }
.side a { color: #ecd2d7; padding: 9px 18px; font-size: 14.5px; font-weight: 500; }
.side a.on { background: rgba(255,255,255,.13); color: #fff; border-left: 3px solid var(--amber); padding-left: 15px; }
.side a:hover { color: #fff; text-decoration: none; }
.side .who { margin-top: auto; padding: 14px 18px; font-size: 12.5px; color: #d8abb4; border-top: 1px solid rgba(255,255,255,.15); }
.main { flex: 1; padding: 26px 30px 60px; max-width: 1160px; min-width: 0; }
.topbar { display: flex; gap: 14px; align-items: center; margin-bottom: 18px; flex-wrap: wrap; }
.topbar h1 { font-size: 24px; margin: 0; }
.topbar form.search { margin-left: auto; flex: 1; max-width: 430px; display: flex; gap: 8px; }
@media (max-width: 860px) { .os { flex-direction: column; } .side { width: 100%; flex-direction: row; flex-wrap: wrap; align-items: center; } .side .who { margin: 0; border: 0; } .main { padding: 18px 14px 50px; } }
</style></head><body>
<div class="os">
  <aside class="side">
    <div class="brand">${logoSvg(26)} Bocco OS</div>
    ${nav}
    <div class="who">${esc(user.name)} · ${esc(user.role)}<br><a href="/os/logout" style="padding:0">Sign out</a></div>
  </aside>
  <div class="main">
    <div class="topbar">
      <h1>${esc(title)}</h1>
      <form class="search" method="get" action="/os/search">
        <input type="search" name="q" placeholder="Ask anything — “watermelon wastage last week”" aria-label="AI search">
        <button class="btn small" type="submit">Ask AI</button>
      </form>
    </div>
    ${content}
  </div>
</div>
</body></html>`;
}

// ── Tiny server-rendered SVG bar chart ─────────────────────────────
export function barChart(data: Array<{ label: string; value: number }>, opts: { width?: number; height?: number; money?: boolean } = {}): string {
  const w = opts.width ?? 720;
  const hgt = opts.height ?? 180;
  if (data.length === 0) return `<p class="muted">No data yet.</p>`;
  const max = Math.max(...data.map((d) => d.value), 1);
  const pad = 6;
  const bw = Math.max(6, (w - pad * 2) / data.length - 6);
  const bars = data
    .map((d, i) => {
      const bh = Math.round((d.value / max) * (hgt - 46));
      const x = pad + i * ((w - pad * 2) / data.length);
      const y = hgt - 24 - bh;
      const showLabel = data.length <= 16 || i % Math.ceil(data.length / 16) === 0;
      return `<rect x="${x.toFixed(1)}" y="${y}" width="${bw.toFixed(1)}" height="${bh}" rx="3" fill="var(--coral)"><title>${esc(d.label)}: ${opts.money ? money(d.value) : inr.format(d.value)}</title></rect>` +
        (showLabel ? `<text x="${(x + bw / 2).toFixed(1)}" y="${hgt - 8}" font-size="10" fill="var(--muted)" text-anchor="middle">${esc(d.label)}</text>` : "");
    })
    .join("");
  return `<div style="overflow-x:auto"><svg viewBox="0 0 ${w} ${hgt}" width="100%" role="img" style="min-width:${Math.min(w, 480)}px"><line x1="0" y1="${hgt - 24}" x2="${w}" y2="${hgt - 24}" stroke="var(--line)"/>${bars}</svg></div>`;
}
