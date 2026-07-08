/** Inventory: items & yields, purchases, wastage, daily stock, daily prices, closing order list. */
import { all, get, run } from "./db.js";
import { audit, requireOs } from "./auth.js";
import { aiEnabled, reorderAdvice } from "./ai.js";
import { esc, h, inr, money, osLayout, raw, readForm, redirect, send, today } from "./util.js";
import type { Route } from "./server.js";
import { storeOptions } from "./routes-os-core.js";

async function itemOptions(selected?: number): Promise<string> {
  const items = await all("SELECT id, name, unit FROM inventory_items WHERE active = 1 ORDER BY name");
  return items
    .map((i) => `<option value="${i.id}" ${Number(i.id) === selected ? "selected" : ""}>${esc(String(i.name))} (${esc(String(i.unit))})</option>`)
    .join("");
}

/** Latest closing stock per item (from daily stock entries). */
async function latestStock(): Promise<Map<number, { closing: number; date: string }>> {
  const rows = await all(
    `SELECT item_id, closing, entry_date FROM stock_entries s
     WHERE entry_date = (SELECT MAX(entry_date) FROM stock_entries s2 WHERE s2.item_id = s.item_id)`,
  );
  const map = new Map<number, { closing: number; date: string }>();
  for (const r of rows) map.set(Number(r.item_id), { closing: Number(r.closing), date: String(r.entry_date) });
  return map;
}

async function inventoryHome(msg = ""): Promise<string> {
  const td = today();
  const [items, stock, usedTodayRows, priceTodayRows] = await Promise.all([
    all("SELECT * FROM inventory_items WHERE active = 1 ORDER BY name"),
    latestStock(),
    all("SELECT item_id, SUM(used) u FROM stock_entries WHERE entry_date = ? GROUP BY item_id", td),
    all("SELECT item_id, price FROM daily_prices WHERE price_date = ?", td),
  ]);
  const usedToday = new Map(usedTodayRows.map((r) => [Number(r.item_id), Number(r.u)]));
  const priceToday = new Map(priceTodayRows.map((r) => [Number(r.item_id), Number(r.price)]));

  const rows = items
    .map((i) => {
      const s = stock.get(Number(i.id));
      const low = s && s.closing < Number(i.par_level);
      return h`<tr>
      <td><strong>${i.name}</strong><br><span class="muted">${i.storage_notes}</span></td>
      <td class="num">${i.unit}</td>
      <td class="r num">${inr.format(Number(i.yield_pct))}%</td>
      <td class="r num">${inr.format(Number(i.par_level))}</td>
      <td class="r num">${s ? raw(`${inr.format(s.closing)} <span class="muted">(${esc(s.date.slice(5))})</span>`) : raw(`<span class="muted">—</span>`)} ${low ? raw(`<span class="pill bad">low</span>`) : ""}</td>
      <td class="r num">${usedToday.has(Number(i.id)) ? inr.format(usedToday.get(Number(i.id))!) : "—"}</td>
      <td class="r money">${priceToday.has(Number(i.id)) ? money(priceToday.get(Number(i.id))) : "—"}</td>
    </tr>`;
    })
    .join("");

  return h`
  ${msg ? raw(`<div class="flash">${esc(msg)}</div>`) : ""}
  <p><a class="btn" href="/os/inventory/entry">Daily stock entry</a> <a class="btn secondary" href="/os/inventory/purchases">Purchases</a> <a class="btn secondary" href="/os/inventory/wastage">Wastage</a> <a class="btn secondary" href="/os/inventory/closing">Closing order list</a></p>
  <div class="card">
    <h3>Add / update item</h3>
    <form method="post" action="/os/inventory/item" class="grid">
      <div><label>Name</label><input name="name" required placeholder="Watermelon"></div>
      <div><label>Unit</label><input name="unit" value="kg"></div>
      <div><label>Yield % after prep</label><input type="number" step="1" min="1" max="100" name="yield_pct" value="100"></div>
      <div><label>Par level (reorder point)</label><input type="number" step="0.1" name="par_level" value="0"></div>
      <div class="full"><label>Storage notes</label><input name="storage_notes" placeholder="Refrigerate once cut, use within 24h"></div>
      <div><button class="btn" type="submit">Save item</button></div>
    </form>
    <p class="muted">Saving with an existing name updates that item — use it to correct yields and par levels as you learn real numbers.</p>
  </div>
  <div class="tablewrap"><table>
  <thead><tr><th>Item</th><th>Unit</th><th class="r">Yield</th><th class="r">Par</th><th class="r">Last closing stock</th><th class="r">Used today</th><th class="r">Today's rate</th></tr></thead>
  <tbody>${raw(rows)}</tbody></table></div>`;
}

async function purchasesPage(): Promise<string> {
  const [list, monthTotalRow, storeOptionsHtml, itemOptionsHtml] = await Promise.all([
    all(`SELECT p.*, i.name item, i.unit FROM purchases p JOIN inventory_items i ON i.id = p.item_id ORDER BY p.buy_date DESC, p.id DESC LIMIT 60`),
    get("SELECT COALESCE(SUM(total),0) s FROM purchases WHERE buy_date >= ?", today().slice(0, 7) + "-01"),
    storeOptions(),
    itemOptions(),
  ]);
  const monthTotal = monthTotalRow!;
  return h`
  <div class="cards"><div class="stat"><div class="label">This month — purchases</div><div class="value">${money(monthTotal.s)}</div></div></div>
  <div class="card"><h3>Record a purchase</h3>
  <form method="post" action="/os/inventory/purchase" class="grid">
    <div><label>Store</label><select name="store_id">${raw(storeOptionsHtml)}</select></div>
    <div><label>Item</label><select name="item_id">${raw(itemOptionsHtml)}</select></div>
    <div><label>Vendor</label><input name="vendor" placeholder="Mandi / vendor name"></div>
    <div><label>Date</label><input type="date" name="buy_date" value="${today()}"></div>
    <div><label>Quantity</label><input type="number" step="0.01" name="qty" required></div>
    <div><label>Rate (₹/unit)</label><input type="number" step="0.01" name="rate" required></div>
    <div><button class="btn" type="submit">Save purchase</button></div>
  </form>
  <p class="muted">Saving a purchase also records the day's rate for that item (daily pricing).</p></div>
  <div class="tablewrap"><table><thead><tr><th>Date</th><th>Item</th><th>Vendor</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Total</th></tr></thead><tbody>
  ${raw(list.map((p) => h`<tr><td class="num">${p.buy_date}</td><td>${p.item}</td><td>${p.vendor}</td><td class="r num">${inr.format(Number(p.qty))} ${p.unit}</td><td class="r money">${money(p.rate)}</td><td class="r money">${money(p.total)}</td></tr>`).join("") || `<tr><td colspan="6" class="muted">No purchases yet.</td></tr>`)}
  </tbody></table></div>`;
}

async function wastagePage(): Promise<string> {
  const [list, month, storeOptionsHtml, itemOptionsHtml] = await Promise.all([
    all(`SELECT w.*, i.name item, i.unit FROM wastage_log w JOIN inventory_items i ON i.id = w.item_id ORDER BY w.waste_date DESC, w.id DESC LIMIT 60`),
    all(
      `SELECT i.name, SUM(w.qty) q, i.unit FROM wastage_log w JOIN inventory_items i ON i.id = w.item_id
       WHERE w.waste_date >= ? GROUP BY i.id ORDER BY q DESC LIMIT 8`,
      today().slice(0, 7) + "-01",
    ),
    storeOptions(),
    itemOptions(),
  ]);
  return h`
  <div class="card"><h3>Log wastage</h3>
  <form method="post" action="/os/inventory/wastage" class="grid">
    <div><label>Store</label><select name="store_id">${raw(storeOptionsHtml)}</select></div>
    <div><label>Item</label><select name="item_id">${raw(itemOptionsHtml)}</select></div>
    <div><label>Quantity</label><input type="number" step="0.01" name="qty" required></div>
    <div><label>Reason</label><select name="reason"><option>spoilage</option><option>cutting loss</option><option>expiry</option><option>damaged in transit</option><option>other</option></select></div>
    <div><label>Date</label><input type="date" name="waste_date" value="${today()}"></div>
    <div><button class="btn" type="submit">Log it</button></div>
  </form></div>
  <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
    <div class="card"><h3>Most wasted this month</h3><table><tbody>
    ${raw(month.map((r) => h`<tr><td>${r.name}</td><td class="r num">${inr.format(Number(r.q))} ${r.unit}</td></tr>`).join("") || `<tr><td class="muted">Nothing logged this month.</td></tr>`)}
    </tbody></table></div>
  </div>
  <div class="tablewrap"><table><thead><tr><th>Date</th><th>Item</th><th class="r">Qty</th><th>Reason</th></tr></thead><tbody>
  ${raw(list.map((w) => h`<tr><td class="num">${w.waste_date}</td><td>${w.item}</td><td class="r num">${inr.format(Number(w.qty))} ${w.unit}</td><td>${w.reason}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No wastage logged yet.</td></tr>`)}
  </tbody></table></div>`;
}

async function entryPage(day: string): Promise<string> {
  const [items, existingRows, purchasesByItemRows, wasteByItemRows] = await Promise.all([
    all("SELECT * FROM inventory_items WHERE active = 1 ORDER BY name"),
    all("SELECT * FROM stock_entries WHERE entry_date = ?", day),
    all("SELECT item_id, SUM(qty) q FROM purchases WHERE buy_date = ? GROUP BY item_id", day),
    all("SELECT item_id, SUM(qty) q FROM wastage_log WHERE waste_date = ? GROUP BY item_id", day),
  ]);
  const existing = new Map(existingRows.map((r) => [Number(r.item_id), r]));
  const purchasesByItem = new Map(purchasesByItemRows.map((r) => [Number(r.item_id), Number(r.q)]));
  const wasteByItem = new Map(wasteByItemRows.map((r) => [Number(r.item_id), Number(r.q)]));
  const rows = items
    .map((i) => {
      const e = existing.get(Number(i.id));
      const bought = purchasesByItem.get(Number(i.id)) ?? 0;
      const wasted = wasteByItem.get(Number(i.id)) ?? 0;
      return h`<tr>
      <td>${i.name} <span class="muted">(${i.unit})</span></td>
      <td class="r"><input style="width:90px" type="number" step="0.01" name="open_${i.id}" value="${e ? Number(e.opening) : ""}" placeholder="0"></td>
      <td class="r num">${inr.format(bought)}</td>
      <td class="r"><input style="width:90px" type="number" step="0.01" name="used_${i.id}" value="${e ? Number(e.used) : ""}" placeholder="0"></td>
      <td class="r num">${inr.format(wasted)}</td>
      <td class="r"><input style="width:90px" type="number" step="0.01" name="close_${i.id}" value="${e ? Number(e.closing) : ""}" placeholder="0"></td>
    </tr>`;
    })
    .join("");
  return h`
  <form method="get" action="/os/inventory/entry" style="display:flex;gap:10px;align-items:end;max-width:320px;margin-bottom:12px">
    <div style="flex:1"><label>Date</label><input type="date" name="day" value="${day}"></div>
    <button class="btn secondary" type="submit">Open</button>
  </form>
  <form method="post" action="/os/inventory/entry">
  <input type="hidden" name="day" value="${day}">
  <div class="tablewrap"><table>
  <thead><tr><th>Item</th><th class="r">Opening</th><th class="r">Purchased</th><th class="r">Used</th><th class="r">Wasted</th><th class="r">Closing count</th></tr></thead>
  <tbody>${raw(rows)}</tbody></table></div>
  <p class="muted">Enter what you actually counted — purchased and wasted come from their own logs. Leave rows blank to skip them. Only fast-moving items need daily counts.</p>
  <button class="btn" type="submit">Save stock for ${day}</button>
  </form>`;
}

async function closingPage(advice = ""): Promise<string> {
  const [items, stock] = await Promise.all([
    all("SELECT * FROM inventory_items WHERE active = 1 ORDER BY name"),
    latestStock(),
  ]);
  const need = items
    .map((i) => {
      const s = stock.get(Number(i.id));
      const closing = s ? s.closing : 0;
      const gap = Number(i.par_level) - closing;
      return { name: String(i.name), unit: String(i.unit), closing, par: Number(i.par_level), gap, hasCount: Boolean(s) };
    })
    .filter((x) => x.gap > 0 && x.par > 0)
    .sort((a, b) => b.gap - a.gap);
  const rows = need
    .map((n) => h`<tr><td>${n.name}</td><td class="r num">${n.hasCount ? inr.format(n.closing) : raw(`<span class="muted">no count</span>`)}</td><td class="r num">${inr.format(n.par)}</td><td class="r num"><strong>${inr.format(n.gap)}</strong> ${n.unit}</td></tr>`)
    .join("");
  return h`
  <p class="muted">Built from the latest closing counts vs par levels. Do the daily stock entry first for an accurate list.</p>
  <div class="tablewrap"><table><thead><tr><th>Item</th><th class="r">In stock</th><th class="r">Par</th><th class="r">Order tomorrow</th></tr></thead>
  <tbody>${raw(rows || `<tr><td colspan="4" class="muted">Nothing below par — either stock is healthy or closing counts haven't been entered yet.</td></tr>`)}</tbody></table></div>
  <div class="card"><h3>AI purchase advice</h3>
  ${advice ? raw(`<div style="white-space:pre-wrap">${esc(advice)}</div>`) : raw(`<p class="muted">Considers stock vs par, the last 7 days' usage and wastage, and yields.</p>
  <form method="post" action="/os/inventory/closing-ai"><button class="btn" type="submit">Get AI advice</button></form>`)}
  </div>`;
}

export const osInventoryRoutes: Route[] = [
  ["GET", /^\/os\/inventory$/, async (req, res, _p, url) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Inventory", await inventoryHome(url.searchParams.get("msg") ?? ""), user, "/os/inventory"));
  }],
  ["POST", /^\/os\/inventory\/item$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const f = await readForm(req);
    const name = (f.get("name") ?? "").trim();
    if (name) {
      const existing = await get("SELECT id FROM inventory_items WHERE lower(name) = lower(?)", name);
      if (existing) {
        await run("UPDATE inventory_items SET unit=?, yield_pct=?, par_level=?, storage_notes=?, active=1 WHERE id=?",
          (f.get("unit") ?? "kg").trim(), Number(f.get("yield_pct")) || 100, Number(f.get("par_level")) || 0, (f.get("storage_notes") ?? "").trim(), Number(existing.id));
        await audit(user.id, "inventory.item.update", "inventory_items", name);
      } else {
        await run("INSERT INTO inventory_items (name, unit, yield_pct, par_level, storage_notes) VALUES (?, ?, ?, ?, ?)",
          name, (f.get("unit") ?? "kg").trim(), Number(f.get("yield_pct")) || 100, Number(f.get("par_level")) || 0, (f.get("storage_notes") ?? "").trim());
        await audit(user.id, "inventory.item.add", "inventory_items", name);
      }
    }
    redirect(res, "/os/inventory?msg=" + encodeURIComponent(`Saved ${name}.`));
  }],

  ["GET", /^\/os\/inventory\/purchases$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Purchases", await purchasesPage(), user, "/os/inventory"));
  }],
  ["POST", /^\/os\/inventory\/purchase$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const f = await readForm(req);
    const qty = Number(f.get("qty")) || 0;
    const rate = Number(f.get("rate")) || 0;
    const itemId = Number(f.get("item_id"));
    const date = f.get("buy_date") || today();
    if (qty > 0 && itemId) {
      await run("INSERT INTO purchases (store_id, item_id, vendor, qty, rate, total, buy_date, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        Number(f.get("store_id")) || 1, itemId, (f.get("vendor") ?? "").trim(), qty, rate, qty * rate, date, user.id);
      await run("INSERT INTO daily_prices (item_id, price_date, price) VALUES (?, ?, ?) ON CONFLICT(item_id, price_date) DO UPDATE SET price = excluded.price", itemId, date, rate);
      await audit(user.id, "inventory.purchase", "purchases", `item#${itemId} ${qty} @ ${rate}`);
    }
    redirect(res, "/os/inventory/purchases");
  }],

  ["GET", /^\/os\/inventory\/wastage$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Wastage", await wastagePage(), user, "/os/inventory"));
  }],
  ["POST", /^\/os\/inventory\/wastage$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const f = await readForm(req);
    const qty = Number(f.get("qty")) || 0;
    if (qty > 0) {
      await run("INSERT INTO wastage_log (store_id, item_id, qty, reason, waste_date, user_id) VALUES (?, ?, ?, ?, ?, ?)",
        Number(f.get("store_id")) || 1, Number(f.get("item_id")), qty, (f.get("reason") ?? "other").trim(), f.get("waste_date") || today(), user.id);
      await audit(user.id, "inventory.wastage", "wastage_log", `item#${f.get("item_id")} ${qty} (${f.get("reason")})`);
    }
    redirect(res, "/os/inventory/wastage");
  }],

  ["GET", /^\/os\/inventory\/entry$/, async (req, res, _p, url) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Daily stock entry", await entryPage(url.searchParams.get("day") || today()), user, "/os/inventory"));
  }],
  ["POST", /^\/os\/inventory\/entry$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const f = await readForm(req);
    const day = f.get("day") || today();
    const [items, purchasesRows, wasteRows] = await Promise.all([
      all("SELECT id FROM inventory_items WHERE active = 1"),
      all("SELECT item_id, SUM(qty) q FROM purchases WHERE buy_date = ? GROUP BY item_id", day),
      all("SELECT item_id, SUM(qty) q FROM wastage_log WHERE waste_date = ? GROUP BY item_id", day),
    ]);
    const purchases = new Map(purchasesRows.map((r) => [Number(r.item_id), Number(r.q)]));
    const waste = new Map(wasteRows.map((r) => [Number(r.item_id), Number(r.q)]));
    const toSave = items
      .map((it) => Number(it.id))
      .filter((id) => (f.get(`open_${id}`) ?? "") !== "" || (f.get(`used_${id}`) ?? "") !== "" || (f.get(`close_${id}`) ?? "") !== "");
    await Promise.all(
      toSave.map((id) =>
        run(
          `INSERT INTO stock_entries (store_id, item_id, entry_date, opening, purchased, used, wasted, closing)
           VALUES (1, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(store_id, item_id, entry_date) DO UPDATE SET opening=excluded.opening, purchased=excluded.purchased, used=excluded.used, wasted=excluded.wasted, closing=excluded.closing`,
          id, day, Number(f.get(`open_${id}`)) || 0, purchases.get(id) ?? 0, Number(f.get(`used_${id}`)) || 0, waste.get(id) ?? 0, Number(f.get(`close_${id}`)) || 0,
        ),
      ),
    );
    const saved = toSave.length;
    await audit(user.id, "inventory.stock_entry", "stock_entries", `${day}: ${saved} items`);
    redirect(res, "/os/inventory?msg=" + encodeURIComponent(`Stock saved for ${day} (${saved} items).`));
  }],

  ["GET", /^\/os\/inventory\/closing$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Closing order list", await closingPage(), user, "/os/inventory"));
  }],
  ["POST", /^\/os\/inventory\/closing-ai$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    let advice: string;
    if (!aiEnabled()) {
      advice = "AI advice needs ANTHROPIC_API_KEY set in the server environment.";
    } else {
      const items = await all(`SELECT i.name, i.unit, i.yield_pct, i.par_level,
        (SELECT closing FROM stock_entries s WHERE s.item_id = i.id ORDER BY entry_date DESC LIMIT 1) AS last_closing,
        (SELECT ROUND(AVG(used)::numeric,2) FROM stock_entries s WHERE s.item_id = i.id AND entry_date >= (CURRENT_DATE - 7)::text) AS avg_daily_use,
        (SELECT COALESCE(SUM(qty),0) FROM wastage_log w WHERE w.item_id = i.id AND waste_date >= (CURRENT_DATE - 7)::text) AS wasted_7d
        FROM inventory_items i WHERE i.active = 1`);
      const context = JSON.stringify({ items });
      try {
        advice = await reorderAdvice(context);
        await audit(user.id, "ai.reorder_advice", "inventory", "");
      } catch (e) {
        advice = "AI advice failed: " + String(e instanceof Error ? e.message : e);
      }
    }
    send(res, 200, osLayout("Closing order list", await closingPage(advice), user, "/os/inventory"));
  }],
];
