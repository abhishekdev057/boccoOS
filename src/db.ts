/**
 * Bocco OS database layer — Neon Postgres over the serverless driver's
 * WebSocket `Pool` (not the one-shot HTTP `neon()` client): most pages fire
 * many queries per request, so one kept-alive connection per invocation
 * beats paying a fresh TLS handshake for every single query. The schema
 * covers every OS module. Uploaded files (invoices, KYC, health reports)
 * are stored as base64 text in Postgres too — Vercel's filesystem is
 * read-only/ephemeral, so nothing can live on disk between requests.
 */
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set — copy .env.example to .env and add your Neon connection string (or set it in the Vercel dashboard).",
  );
}

// Node has no built-in WebSocket client old enough to matter here — wire the `ws` package in.
neonConfig.webSocketConstructor = ws;
// Reuse one physical connection across the several queries a single request
// makes; Neon's pooler still sits behind it, so this stays cheap to hold open.
neonConfig.poolQueryViaFetch = false;

const pool = new Pool({ connectionString, maxUses: Infinity, idleTimeoutMillis: 10_000 });
pool.on("error", (err) => console.error("[db] idle pool client error:", err.message));

export type Row = Record<string, unknown>;

/** Our call sites use SQLite-style `?` placeholders — translate to $1, $2… for Postgres. */
function toPositional(query: string): string {
  let i = 0;
  return query.replace(/\?/g, () => `$${++i}`);
}

/**
 * Neon endpoints auto-suspend when idle (free/scale-to-zero tier), and a
 * pooled connection can go stale between invocations — both surface as a
 * transient failure on the first query. Retry a few times with backoff.
 */
async function execWithRetry(query: string, params: unknown[]): Promise<Row[]> {
  const attempts = 4;
  for (let i = 1; i <= attempts; i++) {
    try {
      const result = await pool.query(query, params);
      return result.rows as Row[];
    } catch (e) {
      const retryable =
        (e as { ["neon:retryable"]?: boolean })["neon:retryable"] === true ||
        /Connection terminated|connection reset|ECONNRESET|read ECONNRESET/i.test(String((e as Error)?.message));
      if (!retryable || i === attempts) throw e;
      await new Promise((r) => setTimeout(r, 300 * i));
    }
  }
  return [];
}

export async function all(query: string, ...params: unknown[]): Promise<Row[]> {
  return execWithRetry(toPositional(query), params);
}
export async function get(query: string, ...params: unknown[]): Promise<Row | undefined> {
  const rows = await all(query, ...params);
  return rows[0];
}
export async function run(query: string, ...params: unknown[]): Promise<void> {
  await execWithRetry(toPositional(query), params);
}

export async function setting(key: string, fallback = ""): Promise<string> {
  const r = await get("SELECT value FROM settings WHERE key = ?", key);
  return r ? String(r.value) : fallback;
}
export async function setSetting(key: string, value: string): Promise<void> {
  await run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}

// ── Uploaded files ────────────────────────────────────────────────────
export async function saveUpload(name: string, data: Buffer, contentType: string): Promise<void> {
  await run(
    "INSERT INTO uploads (name, content_type, data) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET content_type = excluded.content_type, data = excluded.data",
    name,
    contentType || "application/octet-stream",
    data.toString("base64"),
  );
}
export async function readUpload(name: string): Promise<{ data: Buffer; contentType: string } | undefined> {
  const row = await get("SELECT content_type, data FROM uploads WHERE name = ?", name);
  if (!row) return undefined;
  return { data: Buffer.from(String(row.data), "base64"), contentType: String(row.content_type) };
}

// ── Schema — one CREATE TABLE per statement (the HTTP driver can't run
// multiple commands in a single parameterless query), in FK dependency order.
const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS stores (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    address TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1
  )`,

  `CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    pass_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('ADMIN','STAFF','CUSTOMER')),
    store_id INTEGER REFERENCES stores(id),
    phone TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS'))
  )`,

  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS audit_log (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id),
    action TEXT NOT NULL,
    entity TEXT DEFAULT '',
    detail TEXT DEFAULT '',
    at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS'))
  )`,

  // ── Inventory (created before menu/recipes — recipe_ingredients refs it) ──
  `CREATE TABLE IF NOT EXISTS inventory_items (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'kg',
    yield_pct REAL NOT NULL DEFAULT 100,
    par_level REAL NOT NULL DEFAULT 0,
    storage_notes TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1
  )`,

  // ── Menu, recipes, SOPs ────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS menu_categories (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0
  )`,

  `CREATE TABLE IF NOT EXISTS menu_items (
    id SERIAL PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES menu_categories(id),
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    price_regular REAL,
    price_large REAL,
    active INTEGER NOT NULL DEFAULT 1
  )`,

  `CREATE TABLE IF NOT EXISTS addons (
    id SERIAL PRIMARY KEY,
    group_name TEXT NOT NULL,
    name TEXT NOT NULL,
    price REAL NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS recipes (
    id SERIAL PRIMARY KEY,
    menu_item_id INTEGER NOT NULL UNIQUE REFERENCES menu_items(id),
    steps TEXT NOT NULL DEFAULT '[]',
    prep_minutes REAL,
    notes TEXT DEFAULT ''
  )`,

  `CREATE TABLE IF NOT EXISTS recipe_ingredients (
    id SERIAL PRIMARY KEY,
    recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    inventory_item_id INTEGER REFERENCES inventory_items(id),
    name TEXT NOT NULL,
    qty REAL NOT NULL,
    unit TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS sops (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS'))
  )`,

  `CREATE TABLE IF NOT EXISTS checklists (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('opening','closing','deep_cleaning','audit')),
    items TEXT NOT NULL DEFAULT '[]'
  )`,

  `CREATE TABLE IF NOT EXISTS checklist_runs (
    id SERIAL PRIMARY KEY,
    checklist_id INTEGER NOT NULL REFERENCES checklists(id),
    store_id INTEGER NOT NULL REFERENCES stores(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    run_date TEXT NOT NULL,
    done_items TEXT NOT NULL DEFAULT '[]',
    note TEXT DEFAULT '',
    completed_at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS'))
  )`,

  // ── Inventory logs ─────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS purchases (
    id SERIAL PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES stores(id),
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    vendor TEXT DEFAULT '',
    qty REAL NOT NULL,
    rate REAL NOT NULL,
    total REAL NOT NULL,
    buy_date TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS'))
  )`,

  `CREATE TABLE IF NOT EXISTS stock_entries (
    id SERIAL PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES stores(id),
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    entry_date TEXT NOT NULL,
    opening REAL NOT NULL DEFAULT 0,
    purchased REAL NOT NULL DEFAULT 0,
    used REAL NOT NULL DEFAULT 0,
    wasted REAL NOT NULL DEFAULT 0,
    closing REAL NOT NULL DEFAULT 0,
    UNIQUE (store_id, item_id, entry_date)
  )`,

  `CREATE TABLE IF NOT EXISTS wastage_log (
    id SERIAL PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES stores(id),
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    qty REAL NOT NULL,
    reason TEXT NOT NULL,
    waste_date TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id)
  )`,

  `CREATE TABLE IF NOT EXISTS daily_prices (
    id SERIAL PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    price_date TEXT NOT NULL,
    price REAL NOT NULL,
    UNIQUE (item_id, price_date)
  )`,

  // ── Orders (Pine Labs day-end CSV import) ─────────────────────────
  `CREATE TABLE IF NOT EXISTS order_imports (
    id SERIAL PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES stores(id),
    filename TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    imported_at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS')),
    user_id INTEGER REFERENCES users(id)
  )`,

  `CREATE TABLE IF NOT EXISTS orders (
    id SERIAL PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES stores(id),
    ext_id TEXT NOT NULL,
    ordered_at TEXT NOT NULL,
    items_text TEXT DEFAULT '',
    addons_text TEXT DEFAULT '',
    amount REAL NOT NULL,
    payment_mode TEXT DEFAULT '',
    source TEXT NOT NULL DEFAULT 'pinelabs',
    import_id INTEGER REFERENCES order_imports(id),
    UNIQUE (store_id, ext_id, ordered_at)
  )`,

  // ── Accounts ───────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS budget_heads (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    monthly_limit REAL NOT NULL DEFAULT 0,
    is_fixed INTEGER NOT NULL DEFAULT 0
  )`,

  `CREATE TABLE IF NOT EXISTS expenses (
    id SERIAL PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES stores(id),
    head_id INTEGER NOT NULL REFERENCES budget_heads(id),
    spend_date TEXT NOT NULL,
    vendor TEXT DEFAULT '',
    description TEXT DEFAULT '',
    amount REAL NOT NULL,
    invoice_file TEXT DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual',
    user_id INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS'))
  )`,

  // ── Staff ──────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS staff_profiles (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id),
    name TEXT NOT NULL,
    phone TEXT DEFAULT '',
    role_title TEXT DEFAULT '',
    monthly_salary REAL NOT NULL DEFAULT 0,
    joining_date TEXT,
    weekly_off TEXT DEFAULT 'Sunday',
    shift_start TEXT DEFAULT '09:00',
    shift_end TEXT DEFAULT '21:00',
    kyc_notes TEXT DEFAULT '',
    kyc_file TEXT DEFAULT '',
    store_id INTEGER REFERENCES stores(id),
    active INTEGER NOT NULL DEFAULT 1
  )`,

  `CREATE TABLE IF NOT EXISTS attendance (
    id SERIAL PRIMARY KEY,
    staff_id INTEGER NOT NULL REFERENCES staff_profiles(id),
    att_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('present','absent','half_day','leave','week_off')),
    in_time TEXT DEFAULT '',
    out_time TEXT DEFAULT '',
    UNIQUE (staff_id, att_date)
  )`,

  `CREATE TABLE IF NOT EXISTS salary_payments (
    id SERIAL PRIMARY KEY,
    staff_id INTEGER NOT NULL REFERENCES staff_profiles(id),
    pay_month TEXT NOT NULL,
    amount REAL NOT NULL,
    paid_on TEXT NOT NULL,
    notes TEXT DEFAULT '',
    user_id INTEGER REFERENCES users(id)
  )`,

  `CREATE TABLE IF NOT EXISTS policies (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS'))
  )`,

  // ── Legal & compliance ─────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS compliance_items (
    id SERIAL PRIMARY KEY,
    store_id INTEGER REFERENCES stores(id),
    name TEXT NOT NULL,
    category TEXT DEFAULT '',
    frequency TEXT DEFAULT 'yearly',
    next_due TEXT,
    doc_file TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1
  )`,

  // ── Bocco Golden Pass ──────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS pass_plans (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    period TEXT NOT NULL CHECK (period IN ('weekly','monthly')),
    price REAL NOT NULL,
    description TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1
  )`,

  `CREATE TABLE IF NOT EXISTS subscriptions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    plan_id INTEGER NOT NULL REFERENCES pass_plans(id),
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    preferences TEXT DEFAULT '{}',
    health_report_file TEXT DEFAULT '',
    ai_plan TEXT DEFAULT '',
    ai_plan_status TEXT DEFAULT 'none',
    created_at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS'))
  )`,

  `CREATE TABLE IF NOT EXISTS pass_deliveries (
    id SERIAL PRIMARY KEY,
    subscription_id INTEGER NOT NULL REFERENCES subscriptions(id),
    delivery_date TEXT NOT NULL,
    item TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planned',
    UNIQUE (subscription_id, delivery_date)
  )`,

  // ── CCTV ───────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS cameras (
    id SERIAL PRIMARY KEY,
    store_id INTEGER NOT NULL REFERENCES stores(id),
    name TEXT NOT NULL,
    stream_url TEXT NOT NULL,
    notes TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1
  )`,

  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,

  // ── Uploaded files (invoices, KYC, health reports, compliance docs) ──
  `CREATE TABLE IF NOT EXISTS uploads (
    name TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (to_char(now(), 'YYYY-MM-DD HH24:MI:SS'))
  )`,
];

/**
 * Run independent CREATE TABLE statements in parallel waves (by FK
 * dependency) instead of one-by-one — cuts a ~30-round-trip cold start down
 * to a handful of parallel batches. Each statement's table name and its
 * REFERENCES targets are parsed straight out of the SQL text.
 */
async function runSchemaInWaves(statements: string[]): Promise<void> {
  const tableOf = (s: string) => /CREATE TABLE IF NOT EXISTS (\w+)/.exec(s)![1];
  const depsOf = (s: string) => [...s.matchAll(/REFERENCES (\w+)/g)].map((m) => m[1]);
  const pending = statements.map((sql) => ({ sql, table: tableOf(sql), deps: depsOf(sql) }));
  const done = new Set<string>();
  while (pending.length) {
    const ready = pending.filter((p) => p.deps.every((d) => done.has(d)));
    if (ready.length === 0) throw new Error("Schema dependency cycle or unknown table reference");
    await Promise.all(ready.map((p) => execWithRetry(p.sql, [])));
    for (const p of ready) {
      done.add(p.table);
      pending.splice(pending.indexOf(p), 1);
    }
  }
}

let schemaReady: Promise<void> | null = null;
export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = runSchemaInWaves(SCHEMA_STATEMENTS).catch((e) => {
      schemaReady = null; // let the next request retry instead of failing forever
      throw e;
    });
  }
  return schemaReady;
}
