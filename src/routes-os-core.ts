/** OS core: login, dashboard, order management (Pine Labs CSV import), AI search, settings & audit. */
import { all, get, run } from "./db.js";
import { audit, createSession, destroySession, hashPassword, requireOs, verifyPassword } from "./auth.js";
import { aiEnabled, aiSearch } from "./ai.js";
import { barChart, esc, h, inr, money, osLayout, parseCsv, raw, readForm, readMultipart, redirect, send, thisMonth, today } from "./util.js";
import type { Route } from "./server.js";

// ── Helpers ─────────────────────────────────────────────────────────
export async function storeOptions(selected?: number): Promise<string> {
  const stores = await all("SELECT * FROM stores WHERE active = 1");
  return stores
    .map((s) => `<option value="${s.id}" ${Number(s.id) === selected ? "selected" : ""}>${esc(String(s.name))}</option>`)
    .join("");
}

const loginPage = (error = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Bocco OS · Sign in</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@600;700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#8D263C;font-family:Inter,sans-serif}
.box{background:#fff;border-radius:16px;padding:34px 34px 28px;width:min(380px,92vw)}
h1{font-family:Poppins,sans-serif;color:#8D263C;font-size:22px;margin:0 0 4px}
p.sub{color:#7c5f66;font-size:13.5px;margin:0 0 18px}
label{font-size:13px;font-weight:600;color:#8D263C;display:block;margin:12px 0 4px}
input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #d9c8cb;border-radius:8px;font:14.5px Inter,sans-serif}
button{margin-top:18px;width:100%;background:#FD5B57;color:#fff;border:none;border-radius:10px;padding:11px;font:600 15px Inter,sans-serif;cursor:pointer}
.err{background:#fbe3e5;color:#ab2430;border-radius:8px;padding:9px 12px;font-size:13.5px;margin-bottom:6px}
a{color:#FD5B57;font-size:13px}</style></head><body>
<form class="box" method="post" action="/os/login">
<h1>Bocco OS</h1><p class="sub">Internal operating system — staff &amp; admin only.</p>
${error ? `<div class="err">${esc(error)}</div>` : ""}
<label>Email</label><input type="email" name="email" required autofocus>
<label>Password</label><input type="password" name="password" required>
<button type="submit">Sign in</button>
<p style="text-align:center"><a href="/">← back to bocco.fresh</a></p>
</form></body></html>`;

// ── Dashboard ───────────────────────────────────────────────────────
async function dashboard(userId: number): Promise<string> {
  const td = today();
  const month = thisMonth();
  const [salesRow, monthSalesRow, monthExpRow, lowStock, dueSoon, checkedTodayRows, activeSubsRow, last14Rows] = await Promise.all([
    get("SELECT COUNT(*) c, COALESCE(SUM(amount),0) s FROM orders WHERE ordered_at >= ?", td),
    get("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE ordered_at >= ?", month + "-01"),
    get("SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE spend_date >= ?", month + "-01"),
    all(
      `SELECT i.name, i.par_level, i.unit, se.closing FROM inventory_items i
       JOIN (SELECT DISTINCT ON (item_id) item_id, closing FROM stock_entries ORDER BY item_id, entry_date DESC) se ON se.item_id = i.id
       WHERE i.active = 1 AND se.closing < i.par_level ORDER BY (i.par_level - se.closing) DESC LIMIT 8`,
    ),
    all(
      `SELECT name, next_due FROM compliance_items WHERE active = 1 AND next_due IS NOT NULL AND next_due <= (CURRENT_DATE + 15)::text ORDER BY next_due LIMIT 6`,
    ),
    all("SELECT DISTINCT checklist_id FROM checklist_runs WHERE run_date = ?", td),
    get("SELECT COUNT(*) c FROM subscriptions WHERE status = 'active' AND end_date >= ?", td),
    all(
      `SELECT substr(ordered_at, 1, 10) d, SUM(amount) s FROM orders
       WHERE ordered_at >= (CURRENT_DATE - 13)::text GROUP BY d ORDER BY d`,
    ),
  ]);
  const sales = salesRow!, monthSales = monthSalesRow!, monthExp = monthExpRow!, activeSubs = activeSubsRow!;
  const checkedToday = checkedTodayRows.length;
  const last14 = last14Rows.map((r) => ({ label: String(r.d).slice(5), value: Number(r.s) }));
  const aov = Number(sales.c) ? Number(sales.s) / Number(sales.c) : 0;

  return h`
  <div class="cards">
    <div class="stat"><div class="label">Today's sales</div><div class="value">${money(sales.s)}</div><div class="sub">${sales.c} orders · AOV ${money(aov)}</div></div>
    <div class="stat"><div class="label">This month — revenue</div><div class="value">${money(monthSales.s)}</div><div class="sub">from imported orders</div></div>
    <div class="stat"><div class="label">This month — expenses</div><div class="value">${money(monthExp.s)}</div><div class="sub"><a href="/os/accounts">accounts →</a></div></div>
    <div class="stat"><div class="label">Golden Pass</div><div class="value">${activeSubs.c}</div><div class="sub">active subscribers · <a href="/os/pass">today's list →</a></div></div>
    <div class="stat"><div class="label">Checklists today</div><div class="value">${checkedToday}/4</div><div class="sub"><a href="/os/sops">open checklists →</a></div></div>
  </div>
  <h2>Sales — last 14 days</h2>
  <div class="card">${raw(barChart(last14, { money: true }))}</div>
  <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
    <div class="card"><h3>Low stock vs par</h3>${raw(
      lowStock.length
        ? `<table><tbody>${lowStock.map((r) => `<tr><td>${esc(String(r.name))}</td><td class="r money">${inr.format(Number(r.closing))} / ${inr.format(Number(r.par_level))} ${esc(String(r.unit))}</td></tr>`).join("")}</tbody></table><p class="muted"><a href="/os/inventory/closing">full closing order list →</a></p>`
        : `<p class="muted">No low-stock alerts. Enter closing stock daily in Inventory to power this.</p>`,
    )}</div>
    <div class="card"><h3>Compliance due in 15 days</h3>${raw(
      dueSoon.length
        ? `<table><tbody>${dueSoon.map((r) => `<tr><td>${esc(String(r.name))}</td><td class="r">${esc(String(r.next_due))}</td></tr>`).join("")}</tbody></table>`
        : `<p class="muted">Nothing due in the next 15 days.</p>`,
    )}</div>
  </div>`;
}

// ── Orders ──────────────────────────────────────────────────────────
function findCol(header: string[], ...names: string[]): number {
  const lower = header.map((x) => x.toLowerCase().trim());
  for (const n of names) {
    const i = lower.findIndex((x) => x.includes(n));
    if (i !== -1) return i;
  }
  return -1;
}

async function ordersPage(msg = "", dayParam = ""): Promise<string> {
  const day = dayParam || today();
  const orders = await all("SELECT * FROM orders WHERE substr(ordered_at,1,10) = ? ORDER BY ordered_at DESC", day);
  const stats = (await get("SELECT COUNT(*) c, COALESCE(SUM(amount),0) s FROM orders WHERE substr(ordered_at,1,10) = ?", day))!;
  const imports = await all("SELECT oi.*, u.name AS uname FROM order_imports oi LEFT JOIN users u ON u.id = oi.user_id ORDER BY oi.id DESC LIMIT 6");
  const rows = orders
    .map((o) => h`<tr><td class="num">${String(o.ordered_at).slice(11, 16) || "—"}</td><td>${o.ext_id}</td><td>${o.items_text}</td><td>${o.addons_text}</td><td>${o.payment_mode}</td><td class="r money">${money(o.amount)}</td></tr>`)
    .join("");
  return h`
  ${msg ? raw(`<div class="flash">${esc(msg)}</div>`) : ""}
  <div class="cards">
    <div class="stat"><div class="label">${day} — orders</div><div class="value">${stats.c}</div></div>
    <div class="stat"><div class="label">${day} — revenue</div><div class="value">${money(stats.s)}</div></div>
    <div class="stat"><div class="label">${day} — avg order value</div><div class="value">${money(Number(stats.c) ? Number(stats.s) / Number(stats.c) : 0)}</div></div>
  </div>
  <div class="card">
    <h3>Import Pine Labs day-end CSV</h3>
    <form method="post" action="/os/orders/import" enctype="multipart/form-data" class="grid">
      <div><label>Store</label><select name="store_id">${raw(await storeOptions())}</select></div>
      <div class="full"><label>CSV file</label><input type="file" name="csv" accept=".csv,text/csv" required></div>
      <div><button class="btn" type="submit">Import orders</button></div>
    </form>
    <p class="muted">Columns are auto-detected (bill/order no, date, time, items, add-ons, amount, payment mode). Re-uploading the same file is safe — duplicates are skipped.</p>
  </div>
  <form method="get" action="/os/orders" style="margin:16px 0;display:flex;gap:10px;align-items:end;max-width:320px">
    <div style="flex:1"><label>Show day</label><input type="date" name="day" value="${day}"></div>
    <button class="btn secondary" type="submit">Show</button>
  </form>
  <div class="tablewrap"><table><thead><tr><th>Time</th><th>Bill no</th><th>Items</th><th>Add-ons</th><th>Payment</th><th class="r">Amount</th></tr></thead>
  <tbody>${raw(rows || `<tr><td colspan="6" class="muted">No orders on ${esc(day)} — import the day-end CSV above.</td></tr>`)}</tbody></table></div>
  <h3>Recent imports</h3>
  <div class="tablewrap"><table><thead><tr><th>File</th><th>Rows</th><th>By</th><th>When</th></tr></thead><tbody>
  ${raw(imports.map((i) => h`<tr><td>${i.filename}</td><td class="num">${i.row_count}</td><td>${i.uname ?? ""}</td><td>${i.imported_at}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No imports yet.</td></tr>`)}
  </tbody></table></div>`;
}

// ── Routes ──────────────────────────────────────────────────────────
export const osCoreRoutes: Route[] = [
  ["GET", /^\/os\/login$/, (_req, res) => send(res, 200, loginPage())],
  ["POST", /^\/os\/login$/, async (req, res) => {
    const f = await readForm(req);
    const email = (f.get("email") ?? "").trim().toLowerCase();
    const user = await get("SELECT * FROM users WHERE email = ? AND active = 1 AND role IN ('ADMIN','STAFF')", email);
    if (!user || !verifyPassword(f.get("password") ?? "", String(user.pass_hash))) {
      return send(res, 401, loginPage("Wrong email or password."));
    }
    await createSession(res, Number(user.id));
    await audit(Number(user.id), "login", "users", "OS");
    redirect(res, "/os");
  }],
  ["GET", /^\/os\/logout$/, async (req, res) => { await destroySession(req, res); redirect(res, "/os/login"); }],

  ["GET", /^\/os$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Dashboard", await dashboard(user.id), user, "/os"));
  }],

  ["GET", /^\/os\/orders$/, async (req, res, _p, url) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Order management", await ordersPage(url.searchParams.get("msg") ?? "", url.searchParams.get("day") ?? ""), user, "/os/orders"));
  }],

  ["POST", /^\/os\/orders\/import$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const { fields, files } = await readMultipart(req);
    const file = files.find((f) => f.field === "csv");
    if (!file || file.data.length === 0) return redirect(res, "/os/orders?msg=" + encodeURIComponent("No file received."));
    const storeId = Number(fields.get("store_id")) || 1;
    const rows = parseCsv(file.data.toString("utf8"));
    if (rows.length < 2) return redirect(res, "/os/orders?msg=" + encodeURIComponent("CSV appears empty."));
    const header = rows[0];
    const cId = findCol(header, "bill", "order no", "invoice", "receipt", "txn", "transaction");
    const cDate = findCol(header, "date");
    const cTime = findCol(header, "time");
    const cAmount = findCol(header, "amount", "total", "value");
    const cItems = findCol(header, "item", "product", "description");
    const cAddons = findCol(header, "add-on", "addon", "modifier");
    const cPay = findCol(header, "payment", "mode", "tender");
    if (cAmount === -1) return redirect(res, "/os/orders?msg=" + encodeURIComponent("Couldn't find an amount/total column in this CSV. Send me one sample file and I'll map it."));

    const importRow = await get(
      "INSERT INTO order_imports (store_id, filename, row_count, user_id) VALUES (?, ?, ?, ?) RETURNING id",
      storeId, file.filename, rows.length - 1, user.id,
    );
    const importId = Number(importRow!.id);
    const results = await Promise.allSettled(
      rows.slice(1).map((r, idx) => {
        const i = idx + 1;
        const extId = cId !== -1 ? r[cId]?.trim() : `row${i}`;
        const date = cDate !== -1 ? normaliseDate(r[cDate]) : today();
        const time = cTime !== -1 ? (r[cTime] ?? "").trim() : "";
        const orderedAt = time ? `${date} ${time.slice(0, 5)}` : date;
        const amount = Number(String(r[cAmount] ?? "").replace(/[^0-9.-]/g, "")) || 0;
        return run(
          "INSERT INTO orders (store_id, ext_id, ordered_at, items_text, addons_text, amount, payment_mode, import_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          storeId, extId || `row${i}`, orderedAt,
          cItems !== -1 ? (r[cItems] ?? "").trim() : "",
          cAddons !== -1 ? (r[cAddons] ?? "").trim() : "",
          amount, cPay !== -1 ? (r[cPay] ?? "").trim() : "", importId,
        );
      }),
    );
    const added = results.filter((r) => r.status === "fulfilled").length;
    const skipped = results.length - added;
    await audit(user.id, "orders.import", "orders", `${file.filename}: +${added}, dup ${skipped}`);
    redirect(res, "/os/orders?msg=" + encodeURIComponent(`Imported ${added} orders${skipped ? `, skipped ${skipped} duplicates` : ""} from ${file.filename}.`));
  }],

  // ── AI search ────────────────────────────────────────────────────
  ["GET", /^\/os\/search$/, async (req, res, _p, url) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const q = (url.searchParams.get("q") ?? "").trim();
    let body: string;
    if (!q) {
      body = `<div class="card"><p>Ask anything about the business in plain language — sales, stock, wastage, staff, expenses, subscribers.</p><p class="muted">Examples: “total sales last Saturday” · “which item wasted the most this month” · “how much is left in the maintenance budget”.</p></div>`;
    } else if (!aiEnabled()) {
      body = `<div class="flash">AI search needs an Anthropic API key. Set <code>ANTHROPIC_API_KEY</code> in the server environment and restart.</div>`;
    } else {
      await audit(user.id, "ai.search", "", q);
      try {
        const answer = await aiSearch(q);
        body = h`<div class="card"><p class="muted">You asked: “${q}”</p><div style="white-space:pre-wrap">${answer}</div></div>`;
      } catch (e) {
        body = `<div class="flash">AI search failed: ${esc(String(e instanceof Error ? e.message : e))}</div>`;
      }
    }
    send(res, 200, osLayout("AI search", body, user, ""));
  }],

  // ── Settings: stores, users, audit log (admin) ──────────────────
  ["GET", /^\/os\/settings$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const stores = await all("SELECT * FROM stores ORDER BY id");
    const users = await all("SELECT * FROM users WHERE role IN ('ADMIN','STAFF') ORDER BY role, id");
    const log = await all("SELECT a.*, u.name uname FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 40");
    const body = h`
    <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(330px,1fr))">
      <div class="card"><h3>Stores</h3>
        <table><tbody>${raw(stores.map((s) => h`<tr><td>#${s.id} ${s.name}</td><td>${s.address}</td><td>${raw(Number(s.active) ? `<span class="pill good">active</span>` : `<span class="pill">off</span>`)}</td></tr>`).join(""))}</tbody></table>
        <form method="post" action="/os/settings/store" class="grid" style="margin-top:10px">
          <div><label>New store name</label><input name="name" required></div>
          <div><label>Address</label><input name="address"></div>
          <div><button class="btn small" type="submit">Add store</button></div>
        </form></div>
      <div class="card"><h3>OS users</h3>
        <table><tbody>${raw(users.map((u) => h`<tr><td>${u.name}<br><span class="muted">${u.email}</span></td><td><span class="pill ${u.role === "ADMIN" ? "warn" : ""}">${u.role}</span></td><td>${raw(Number(u.active) ? `<form method="post" action="/os/settings/user-off" style="display:inline"><input type="hidden" name="id" value="${u.id}"><button class="btn small secondary">deactivate</button></form>` : `<span class="pill">inactive</span>`)}</td></tr>`).join(""))}</tbody></table>
        <form method="post" action="/os/settings/user" class="grid" style="margin-top:10px">
          <div><label>Name</label><input name="name" required></div>
          <div><label>Email</label><input type="email" name="email" required></div>
          <div><label>Password</label><input name="password" required minlength="6"></div>
          <div><label>Role</label><select name="role"><option>STAFF</option><option>ADMIN</option></select></div>
          <div><button class="btn small" type="submit">Add user</button></div>
        </form>
        <form method="post" action="/os/settings/reset-pass" class="grid" style="margin-top:10px">
          <div><label>Reset password — email</label><input type="email" name="email" required></div>
          <div><label>New password</label><input name="password" required minlength="6"></div>
          <div><button class="btn small secondary" type="submit">Reset</button></div>
        </form></div>
    </div>
    <h2>Audit log — every action, by user ID</h2>
    <div class="tablewrap"><table><thead><tr><th>When</th><th>User</th><th>Action</th><th>Detail</th></tr></thead><tbody>
    ${raw(log.map((l) => h`<tr><td class="num">${l.at}</td><td>${l.uname ?? "—"}</td><td>${l.action}</td><td>${l.detail}</td></tr>`).join(""))}
    </tbody></table></div>`;
    send(res, 200, osLayout("Settings", body, user, "/os/settings"));
  }],

  ["POST", /^\/os\/settings\/store$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    await run("INSERT INTO stores (name, address) VALUES (?, ?)", (f.get("name") ?? "").trim(), (f.get("address") ?? "").trim());
    await audit(user.id, "settings.store.add", "stores", f.get("name") ?? "");
    redirect(res, "/os/settings");
  }],
  ["POST", /^\/os\/settings\/user$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    const email = (f.get("email") ?? "").trim().toLowerCase();
    if (!(await get("SELECT id FROM users WHERE email = ?", email))) {
      await run("INSERT INTO users (name, email, pass_hash, role) VALUES (?, ?, ?, ?)", (f.get("name") ?? "").trim(), email, hashPassword(f.get("password") ?? ""), f.get("role") === "ADMIN" ? "ADMIN" : "STAFF");
      await audit(user.id, "settings.user.add", "users", `${email} (${f.get("role")})`);
    }
    redirect(res, "/os/settings");
  }],
  ["POST", /^\/os\/settings\/user-off$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    const id = Number(f.get("id"));
    if (id !== user.id) {
      await run("UPDATE users SET active = 0 WHERE id = ?", id);
      await run("DELETE FROM sessions WHERE user_id = ?", id);
      await audit(user.id, "settings.user.deactivate", "users", `#${id}`);
    }
    redirect(res, "/os/settings");
  }],
  ["POST", /^\/os\/settings\/reset-pass$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    const email = (f.get("email") ?? "").trim().toLowerCase();
    await run("UPDATE users SET pass_hash = ? WHERE email = ?", hashPassword(f.get("password") ?? ""), email);
    await audit(user.id, "settings.user.reset_password", "users", email);
    redirect(res, "/os/settings");
  }],
];

function normaliseDate(s: string | undefined): string {
  const v = (s ?? "").trim();
  // dd/mm/yyyy or dd-mm-yyyy → yyyy-mm-dd
  const m = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/.exec(v);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (iso) return v.slice(0, 10);
  return today();
}
