/** Accounts: budget planning, expenses & bills, AI invoice capture, NL budget queries, analytics. */
import path from "node:path";
import { all, get, run, saveUpload } from "./db.js";
import { audit, requireOs } from "./auth.js";
import { aiEnabled, budgetAnswer, extractInvoice } from "./ai.js";
import { barChart, esc, h, inr, money, osLayout, raw, readForm, readMultipart, redirect, send, thisMonth, today } from "./util.js";
import type { Route } from "./server.js";
import { storeOptions } from "./routes-os-core.js";

async function headOptions(selected?: number): Promise<string> {
  const heads = await all("SELECT * FROM budget_heads ORDER BY name");
  return heads
    .map((x) => `<option value="${x.id}" ${Number(x.id) === selected ? "selected" : ""}>${esc(String(x.name))}</option>`)
    .join("");
}

async function budgetStatus(month: string) {
  return all(
    `SELECT b.id, b.name, b.monthly_limit, b.is_fixed, COALESCE(SUM(e.amount), 0) AS spent
     FROM budget_heads b
     LEFT JOIN expenses e ON e.head_id = b.id AND substr(e.spend_date, 1, 7) = ?
     GROUP BY b.id ORDER BY b.name`,
    month,
  );
}

async function accountsPage(month: string, flash = "", aiAnswer = ""): Promise<string> {
  const [heads, revenueRow, expenses, storeOptionsHtml, headOptionsHtml] = await Promise.all([
    budgetStatus(month),
    get("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE substr(ordered_at,1,7) = ?", month),
    all(
      `SELECT e.*, b.name head FROM expenses e JOIN budget_heads b ON b.id = e.head_id
       WHERE substr(e.spend_date,1,7) = ? ORDER BY e.spend_date DESC, e.id DESC LIMIT 80`,
      month,
    ),
    storeOptions(),
    headOptions(),
  ]);
  const revenue = revenueRow!;
  const totalBudget = heads.reduce((a, r) => a + Number(r.monthly_limit), 0);
  const totalSpent = heads.reduce((a, r) => a + Number(r.spent), 0);
  const fixed = heads.filter((r) => Number(r.is_fixed)).reduce((a, r) => a + Number(r.spent), 0);
  const variable = totalSpent - fixed;

  const budgetRows = heads
    .map((r) => {
      const remaining = Number(r.monthly_limit) - Number(r.spent);
      const pct = Number(r.monthly_limit) > 0 ? (Number(r.spent) / Number(r.monthly_limit)) * 100 : 0;
      const pill = pct >= 100 ? "bad" : pct >= 80 ? "warn" : "good";
      return h`<tr>
      <td>${r.name} ${Number(r.is_fixed) ? raw(`<span class="pill">fixed</span>`) : ""}</td>
      <td class="r money">${money(r.monthly_limit)}</td>
      <td class="r money">${money(r.spent)}</td>
      <td class="r money"><span class="pill ${pill}">${money(remaining)}</span></td>
      <td class="r"><form method="post" action="/os/accounts/head" style="display:flex;gap:6px;justify-content:flex-end"><input type="hidden" name="id" value="${r.id}"><input style="width:110px" type="number" step="100" name="monthly_limit" value="${Number(r.monthly_limit)}"><button class="btn small secondary">set</button></form></td>
    </tr>`;
    })
    .join("");

  const expRows = expenses
    .map((e) => h`<tr><td class="num">${e.spend_date}</td><td>${e.head}</td><td>${e.vendor}<br><span class="muted">${e.description}</span></td>
    <td>${e.invoice_file ? raw(`<a href="/files/${esc(String(e.invoice_file))}" target="_blank">bill</a>`) : ""} ${e.source === "ai_invoice" ? raw(`<span class="pill warn">AI</span>`) : ""}</td>
    <td class="r money">${money(e.amount)}</td></tr>`)
    .join("");

  const byHead = heads.filter((r) => Number(r.spent) > 0).map((r) => ({ label: String(r.name), value: Number(r.spent) }));

  return h`
  ${flash ? raw(`<div class="flash">${esc(flash)}</div>`) : ""}
  <form method="get" action="/os/accounts" style="display:flex;gap:10px;align-items:end;max-width:300px;margin-bottom:14px">
    <div style="flex:1"><label>Month</label><input type="month" name="month" value="${month}"></div>
    <button class="btn secondary" type="submit">Show</button>
  </form>
  <div class="cards">
    <div class="stat"><div class="label">Revenue (${month})</div><div class="value">${money(revenue.s)}</div></div>
    <div class="stat"><div class="label">Expenses</div><div class="value">${money(totalSpent)}</div><div class="sub">of ${money(totalBudget)} budget</div></div>
    <div class="stat"><div class="label">Fixed / variable</div><div class="value">${money(fixed)}</div><div class="sub">variable ${money(variable)}</div></div>
    <div class="stat"><div class="label">Gross position</div><div class="value">${money(Number(revenue.s) - totalSpent)}</div><div class="sub">revenue − expenses</div></div>
  </div>

  <div class="card" style="border-left:4px solid var(--amber)">
    <h3>Ask the budget</h3>
    <form method="post" action="/os/accounts/ask" style="display:flex;gap:10px;flex-wrap:wrap">
      <input type="hidden" name="month" value="${month}">
      <input style="flex:1;min-width:240px" name="q" placeholder="Can I spend ₹4,000 on freezer repair this month?" required>
      <button class="btn" type="submit">Ask</button>
    </form>
    ${aiAnswer ? raw(`<div style="white-space:pre-wrap;margin-top:12px;background:var(--gray);border-radius:10px;padding:12px">${esc(aiAnswer)}</div>`) : ""}
  </div>

  <h2>Budgets — ${month}</h2>
  <div class="tablewrap"><table><thead><tr><th>Head</th><th class="r">Budget</th><th class="r">Spent</th><th class="r">Remaining</th><th class="r">Change limit</th></tr></thead>
  <tbody>${raw(budgetRows)}</tbody></table></div>
  <form method="post" action="/os/accounts/head-new" class="grid" style="max-width:560px">
    <div><label>New budget head</label><input name="name" placeholder="e.g. Delivery charges" required></div>
    <div><label>Monthly limit</label><input type="number" step="100" name="monthly_limit" value="0"></div>
    <div><label>Type</label><select name="is_fixed"><option value="0">variable</option><option value="1">fixed</option></select></div>
    <div><button class="btn small" type="submit">Add head</button></div>
  </form>

  <h2>Record spending</h2>
  <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(330px,1fr))">
    <div class="card"><h3>AI invoice capture</h3>
      <p class="muted">Photograph the bill — date, vendor, amount and budget head are read automatically; you confirm before it's saved.</p>
      <form method="post" action="/os/accounts/invoice-ai" enctype="multipart/form-data" class="grid">
        <div class="full"><label>Bill / receipt photo</label><input type="file" name="photo" accept="image/*" required></div>
        <div><label>Store</label><select name="store_id">${raw(storeOptionsHtml)}</select></div>
        <div><button class="btn" type="submit">Read the bill</button></div>
      </form></div>
    <div class="card"><h3>Manual entry</h3>
      <form method="post" action="/os/accounts/expense" class="grid">
        <div><label>Date</label><input type="date" name="spend_date" value="${today()}"></div>
        <div><label>Head</label><select name="head_id">${raw(headOptionsHtml)}</select></div>
        <div><label>Vendor</label><input name="vendor"></div>
        <div><label>Amount</label><input type="number" step="0.01" name="amount" required></div>
        <div class="full"><label>Description</label><input name="description"></div>
        <div><label>Store</label><select name="store_id">${raw(storeOptionsHtml)}</select></div>
        <div><button class="btn" type="submit">Save expense</button></div>
      </form></div>
  </div>

  <h2>Spending by head</h2>
  <div class="card">${raw(barChart(byHead, { money: true }))}</div>

  <h2>Expenses — ${month}</h2>
  <div class="tablewrap"><table><thead><tr><th>Date</th><th>Head</th><th>Vendor / detail</th><th>Bill</th><th class="r">Amount</th></tr></thead>
  <tbody>${raw(expRows || `<tr><td colspan="5" class="muted">No expenses recorded for ${esc(month)}.</td></tr>`)}</tbody></table></div>`;
}

/** Confirmation page after AI extraction — nothing is saved until admin approves. */
async function confirmPage(extract: { spend_date: string; vendor: string; description: string; amount: number; suggested_head: string }, file: string, storeId: number, budgetNote: string): Promise<string> {
  const heads = await all("SELECT * FROM budget_heads ORDER BY name");
  const suggested = heads.find((x) => String(x.name).toLowerCase() === extract.suggested_head.toLowerCase());
  return h`
  <div class="card" style="max-width:640px">
    <h3>Confirm what the AI read</h3>
    ${budgetNote ? raw(`<div class="flash">${esc(budgetNote)}</div>`) : ""}
    <form method="post" action="/os/accounts/expense" class="grid">
      <input type="hidden" name="invoice_file" value="${file}">
      <input type="hidden" name="source" value="ai_invoice">
      <input type="hidden" name="store_id" value="${storeId}">
      <div><label>Date</label><input type="date" name="spend_date" value="${extract.spend_date}"></div>
      <div><label>Head</label><select name="head_id">${raw(heads.map((x) => `<option value="${x.id}" ${suggested && x.id === suggested.id ? "selected" : ""}>${esc(String(x.name))}</option>`).join(""))}</select></div>
      <div><label>Vendor</label><input name="vendor" value="${extract.vendor}"></div>
      <div><label>Amount</label><input type="number" step="0.01" name="amount" value="${extract.amount}"></div>
      <div class="full"><label>Description</label><input name="description" value="${extract.description}"></div>
      <div><button class="btn" type="submit">Save to ledger</button> <a class="btn secondary" href="/os/accounts">Discard</a></div>
    </form>
    <p style="margin-top:12px"><img src="/files/${file}" alt="uploaded bill" style="max-width:100%;border-radius:10px;border:1px solid var(--line)"></p>
  </div>`;
}

export const osAccountsRoutes: Route[] = [
  ["GET", /^\/os\/accounts$/, async (req, res, _p, url) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    send(res, 200, osLayout("Accounts", await accountsPage(url.searchParams.get("month") || thisMonth(), url.searchParams.get("msg") ?? ""), user, "/os/accounts"));
  }],

  ["POST", /^\/os\/accounts\/head$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    await run("UPDATE budget_heads SET monthly_limit = ? WHERE id = ?", Number(f.get("monthly_limit")) || 0, Number(f.get("id")));
    await audit(user.id, "accounts.budget.set", "budget_heads", `#${f.get("id")} → ${f.get("monthly_limit")}`);
    redirect(res, "/os/accounts");
  }],
  ["POST", /^\/os\/accounts\/head-new$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    const name = (f.get("name") ?? "").trim();
    if (name && !(await get("SELECT id FROM budget_heads WHERE lower(name) = lower(?)", name))) {
      await run("INSERT INTO budget_heads (name, monthly_limit, is_fixed) VALUES (?, ?, ?)", name, Number(f.get("monthly_limit")) || 0, Number(f.get("is_fixed")) ? 1 : 0);
      await audit(user.id, "accounts.head.add", "budget_heads", name);
    }
    redirect(res, "/os/accounts");
  }],

  ["POST", /^\/os\/accounts\/expense$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    const amount = Number(f.get("amount")) || 0;
    if (amount > 0) {
      await run(
        "INSERT INTO expenses (store_id, head_id, spend_date, vendor, description, amount, invoice_file, source, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        Number(f.get("store_id")) || 1, Number(f.get("head_id")), f.get("spend_date") || today(),
        (f.get("vendor") ?? "").trim(), (f.get("description") ?? "").trim(), amount,
        (f.get("invoice_file") ?? "").trim(), f.get("source") === "ai_invoice" ? "ai_invoice" : "manual", user.id,
      );
      await audit(user.id, "accounts.expense.add", "expenses", `${money(amount)} → head#${f.get("head_id")} (${f.get("source") ?? "manual"})`);
      // Budget check for the flash message
      const month = String(f.get("spend_date") || today()).slice(0, 7);
      const status = await get(
        `SELECT b.name, b.monthly_limit, COALESCE(SUM(e.amount),0) spent FROM budget_heads b
         LEFT JOIN expenses e ON e.head_id = b.id AND substr(e.spend_date,1,7) = ? WHERE b.id = ? GROUP BY b.id`,
        month, Number(f.get("head_id")),
      );
      let msg = "Expense saved.";
      if (status) {
        const remaining = Number(status.monthly_limit) - Number(status.spent);
        msg = remaining < 0
          ? `Saved — but ${status.name} is now ₹${inr.format(-remaining)} OVER its ${month} budget.`
          : `Saved. ${status.name} has ${money(remaining)} left for ${month}.`;
      }
      return redirect(res, "/os/accounts?msg=" + encodeURIComponent(msg));
    }
    redirect(res, "/os/accounts");
  }],

  ["POST", /^\/os\/accounts\/invoice-ai$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const { fields, files } = await readMultipart(req);
    const photo = files.find((x) => x.field === "photo" && x.data.length > 0);
    if (!photo) return redirect(res, "/os/accounts?msg=" + encodeURIComponent("No photo received."));
    const safe = `invoice-${Date.now()}${path.extname(photo.filename).slice(0, 8) || ".jpg"}`;
    await saveUpload(safe, photo.data, photo.contentType);
    if (!aiEnabled()) {
      return redirect(res, "/os/accounts?msg=" + encodeURIComponent("Photo saved, but AI reading needs ANTHROPIC_API_KEY. Enter the bill manually and attach it later."));
    }
    try {
      const heads = (await all("SELECT name FROM budget_heads")).map((x) => String(x.name));
      const extract = await extractInvoice(photo.data.toString("base64"), photo.contentType || "image/jpeg", heads);
      await audit(user.id, "ai.invoice.extract", "expenses", `${extract.vendor} ${money(extract.amount)} → ${extract.suggested_head}`);
      // Budget guard note shown on the confirm screen
      const month = extract.spend_date.slice(0, 7);
      const status = await get(
        `SELECT b.name, b.monthly_limit, COALESCE(SUM(e.amount),0) spent FROM budget_heads b
         LEFT JOIN expenses e ON e.head_id = b.id AND substr(e.spend_date,1,7) = ?
         WHERE lower(b.name) = lower(?) GROUP BY b.id`,
        month, extract.suggested_head,
      );
      let note = "";
      if (status) {
        const remaining = Number(status.monthly_limit) - Number(status.spent);
        note = remaining < extract.amount
          ? `Heads up: ${status.name} has only ${money(remaining)} left this month — this bill of ${money(extract.amount)} would exceed the budget.`
          : `${status.name} has ${money(remaining)} left this month; this bill fits.`;
      }
      send(res, 200, osLayout("Confirm invoice", await confirmPage(extract, safe, Number(fields.get("store_id")) || 1, note), user, "/os/accounts"));
    } catch (e) {
      redirect(res, "/os/accounts?msg=" + encodeURIComponent("AI couldn't read that photo (" + String(e instanceof Error ? e.message : e).slice(0, 120) + "). Try a clearer shot or enter it manually."));
    }
  }],

  ["POST", /^\/os\/accounts\/ask$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    const month = f.get("month") || thisMonth();
    const q = (f.get("q") ?? "").trim();
    let answer = "";
    if (!aiEnabled()) {
      answer = "The budget assistant needs ANTHROPIC_API_KEY set in the server environment.";
    } else if (q) {
      const status = await budgetStatus(String(month));
      const context = JSON.stringify({
        month,
        heads: status.map((r) => ({ head: r.name, budget: r.monthly_limit, spent: r.spent, remaining: Number(r.monthly_limit) - Number(r.spent), fixed: Boolean(Number(r.is_fixed)) })),
      });
      try {
        answer = await budgetAnswer(q, context);
        await audit(user.id, "ai.budget.query", "budget_heads", q);
      } catch (e) {
        answer = "AI query failed: " + String(e instanceof Error ? e.message : e);
      }
    }
    send(res, 200, osLayout("Accounts", await accountsPage(String(month), "", answer), user, "/os/accounts"));
  }],
];
