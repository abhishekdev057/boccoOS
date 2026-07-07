/**
 * Bocco OS database layer — Node's built-in SQLite, zero external dependencies.
 * The schema covers every OS module; DATA_DIR can live on any persistent disk.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

export const DATA_DIR = process.env.BOCCO_DATA_DIR ?? path.resolve("data");
export const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, "bocco.db"));
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN','STAFF','CUSTOMER')),
  store_id INTEGER REFERENCES stores(id),
  phone TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ── Menu, recipes, SOPs ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS menu_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES menu_categories(id),
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  price_regular REAL,
  price_large REAL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS addons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_name TEXT NOT NULL,
  name TEXT NOT NULL,
  price REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  menu_item_id INTEGER NOT NULL UNIQUE REFERENCES menu_items(id),
  steps TEXT NOT NULL DEFAULT '[]',        -- JSON array of step strings
  prep_minutes REAL,
  notes TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS recipe_ingredients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  inventory_item_id INTEGER REFERENCES inventory_items(id),
  name TEXT NOT NULL,
  qty REAL NOT NULL,
  unit TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL,                  -- e.g. Inventory, Hygiene, Store ops
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS checklists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('opening','closing','deep_cleaning','audit')),
  items TEXT NOT NULL DEFAULT '[]'         -- JSON array of item strings
);

CREATE TABLE IF NOT EXISTS checklist_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  checklist_id INTEGER NOT NULL REFERENCES checklists(id),
  store_id INTEGER NOT NULL REFERENCES stores(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  run_date TEXT NOT NULL,
  done_items TEXT NOT NULL DEFAULT '[]',   -- JSON array of checked indexes
  note TEXT DEFAULT '',
  completed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ── Inventory ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS inventory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'kg',
  yield_pct REAL NOT NULL DEFAULT 100,     -- usable % after peeling/cutting
  par_level REAL NOT NULL DEFAULT 0,       -- reorder up to this level
  storage_notes TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  vendor TEXT DEFAULT '',
  qty REAL NOT NULL,
  rate REAL NOT NULL,
  total REAL NOT NULL,
  buy_date TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stock_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  entry_date TEXT NOT NULL,
  opening REAL NOT NULL DEFAULT 0,
  purchased REAL NOT NULL DEFAULT 0,
  used REAL NOT NULL DEFAULT 0,
  wasted REAL NOT NULL DEFAULT 0,
  closing REAL NOT NULL DEFAULT 0,
  UNIQUE (store_id, item_id, entry_date)
);

CREATE TABLE IF NOT EXISTS wastage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  qty REAL NOT NULL,
  reason TEXT NOT NULL,                    -- spoilage / cutting loss / expiry / other
  waste_date TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS daily_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  price_date TEXT NOT NULL,
  price REAL NOT NULL,
  UNIQUE (item_id, price_date)
);

-- ── Orders (Pine Labs day-end CSV import) ─────────────────────────
CREATE TABLE IF NOT EXISTS order_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  filename TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  ext_id TEXT NOT NULL,                    -- Pine Labs bill / order number
  ordered_at TEXT NOT NULL,
  items_text TEXT DEFAULT '',
  addons_text TEXT DEFAULT '',
  amount REAL NOT NULL,
  payment_mode TEXT DEFAULT '',
  source TEXT NOT NULL DEFAULT 'pinelabs',
  import_id INTEGER REFERENCES order_imports(id),
  UNIQUE (store_id, ext_id, ordered_at)
);

-- ── Accounts ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS budget_heads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  monthly_limit REAL NOT NULL DEFAULT 0,
  is_fixed INTEGER NOT NULL DEFAULT 0      -- fixed cost (rent, salary) vs variable
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  head_id INTEGER NOT NULL REFERENCES budget_heads(id),
  spend_date TEXT NOT NULL,
  vendor TEXT DEFAULT '',
  description TEXT DEFAULT '',
  amount REAL NOT NULL,
  invoice_file TEXT DEFAULT '',            -- stored upload filename
  source TEXT NOT NULL DEFAULT 'manual',   -- manual | ai_invoice
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ── Staff ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS staff_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
);

CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES staff_profiles(id),
  att_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('present','absent','half_day','leave','week_off')),
  in_time TEXT DEFAULT '',
  out_time TEXT DEFAULT '',
  UNIQUE (staff_id, att_date)
);

CREATE TABLE IF NOT EXISTS salary_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES staff_profiles(id),
  pay_month TEXT NOT NULL,                 -- YYYY-MM
  amount REAL NOT NULL,
  paid_on TEXT NOT NULL,
  notes TEXT DEFAULT '',
  user_id INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS policies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ── Legal & compliance ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS compliance_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER REFERENCES stores(id),
  name TEXT NOT NULL,
  category TEXT DEFAULT '',                -- licence / tax / safety / other
  frequency TEXT DEFAULT 'yearly',         -- monthly / quarterly / half_yearly / yearly / one_time
  next_due TEXT,
  doc_file TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

-- ── Bocco Golden Pass ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS pass_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  period TEXT NOT NULL CHECK (period IN ('weekly','monthly')),
  price REAL NOT NULL,
  description TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  plan_id INTEGER NOT NULL REFERENCES pass_plans(id),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',   -- active / paused / expired / cancelled
  preferences TEXT DEFAULT '{}',           -- JSON: likes, dislikes, allergies, goals, delivery
  health_report_file TEXT DEFAULT '',
  ai_plan TEXT DEFAULT '',                 -- admin-approved plan text
  ai_plan_status TEXT DEFAULT 'none',      -- none / draft / approved
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pass_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id INTEGER NOT NULL REFERENCES subscriptions(id),
  delivery_date TEXT NOT NULL,
  item TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned',  -- planned / prepared / delivered / skipped
  UNIQUE (subscription_id, delivery_date)
);

-- ── CCTV ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS cameras (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  stream_url TEXT NOT NULL,                -- HLS/WebRTC URL from the go2rtc relay
  notes TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

export type Row = Record<string, unknown>;

export function all(sql: string, ...params: unknown[]): Row[] {
  return db.prepare(sql).all(...(params as never[])) as Row[];
}
export function get(sql: string, ...params: unknown[]): Row | undefined {
  return db.prepare(sql).get(...(params as never[])) as Row | undefined;
}
export function run(sql: string, ...params: unknown[]) {
  return db.prepare(sql).run(...(params as never[]));
}
export function setting(key: string, fallback = ""): string {
  const r = get("SELECT value FROM settings WHERE key = ?", key);
  return r ? String(r.value) : fallback;
}
export function setSetting(key: string, value: string) {
  run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}
