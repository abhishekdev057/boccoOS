/** Menu & recipes + SOPs & checklists. */
import { all, get, run } from "./db.js";
import { audit, requireOs } from "./auth.js";
import { esc, h, inr, money, osLayout, raw, readForm, redirect, send, today } from "./util.js";
import type { Route } from "./server.js";

// ── Menu & recipes ─────────────────────────────────────────────────
async function menuHome(): Promise<string> {
  const cats = await all("SELECT * FROM menu_categories ORDER BY sort");
  const sections = (
    await Promise.all(
      cats.map(async (c) => {
        const items = await all("SELECT * FROM menu_items WHERE category_id = ? ORDER BY id", Number(c.id));
        const rows = (
          await Promise.all(
            items.map(async (i) => {
              const recipe = await get("SELECT id FROM recipes WHERE menu_item_id = ?", Number(i.id));
              return h`<tr>
              <td>${Number(i.active) ? "" : raw(`<span class="pill">off menu</span> `)}<strong>${i.name}</strong>${i.description ? raw(`<br><span class="muted">${esc(String(i.description))}</span>`) : ""}</td>
              <td class="r money">${money(i.price_regular)}${i.price_large ? " / " + money(i.price_large) : ""}</td>
              <td class="r">${recipe ? raw(`<a class="btn small secondary" href="/os/recipes/${Number(i.id)}">recipe</a>`) : raw(`<a class="btn small" href="/os/recipes/${Number(i.id)}">+ add recipe</a>`)}</td>
              <td class="r"><form method="post" action="/os/menu/toggle"><input type="hidden" name="id" value="${i.id}"><button class="btn small secondary">${Number(i.active) ? "hide" : "show"}</button></form></td>
            </tr>`;
            }),
          )
        ).join("");
        return h`<h2>${c.name}</h2><div class="tablewrap"><table><tbody>${raw(rows)}</tbody></table></div>`;
      }),
    )
  ).join("");
  return h`
  <div class="card"><h3>Add menu item</h3>
  <form method="post" action="/os/menu/item" class="grid">
    <div><label>Category</label><select name="category_id">${raw(cats.map((c) => `<option value="${c.id}">${esc(String(c.name))}</option>`).join(""))}</select></div>
    <div><label>Name</label><input name="name" required></div>
    <div><label>Description</label><input name="description"></div>
    <div><label>Price regular</label><input type="number" step="1" name="price_regular" required></div>
    <div><label>Price large (optional)</label><input type="number" step="1" name="price_large"></div>
    <div><button class="btn" type="submit">Add item</button></div>
  </form></div>
  ${raw(sections)}`;
}

async function recipePage(itemId: number): Promise<string> {
  const item = await get("SELECT m.*, c.name cat FROM menu_items m JOIN menu_categories c ON c.id = m.category_id WHERE m.id = ?", itemId);
  if (!item) return `<p>Menu item not found.</p>`;
  const recipe = await get("SELECT * FROM recipes WHERE menu_item_id = ?", itemId);
  const ingredients = recipe ? await all("SELECT * FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id", Number(recipe.id)) : [];
  const steps: string[] = recipe ? JSON.parse(String(recipe.steps || "[]")) : [];
  const invOptions = (await all("SELECT id, name FROM inventory_items WHERE active = 1 ORDER BY name"))
    .map((i) => `<option value="${i.id}">${esc(String(i.name))}</option>`).join("");

  return h`
  <p><a href="/os/menu">← Menu</a></p>
  <div class="card">
    <h3>${item.name} <span class="muted">· ${item.cat} · ${money(item.price_regular)}${item.price_large ? " / " + money(item.price_large) : ""}</span></h3>
    ${recipe && recipe.prep_minutes ? raw(`<p class="pill">prep ~${esc(String(recipe.prep_minutes))} min</p>`) : ""}
    <h4>Ingredients</h4>
    <div class="tablewrap"><table><tbody>
    ${raw(ingredients.map((g) => h`<tr><td>${g.name}</td><td class="r num">${inr.format(Number(g.qty))} ${g.unit}</td>
      <td class="r"><form method="post" action="/os/recipes/${itemId}/ing-del"><input type="hidden" name="id" value="${g.id}"><button class="btn small secondary">remove</button></form></td></tr>`).join("") || `<tr><td class="muted">No ingredients yet.</td></tr>`)}
    </tbody></table></div>
    <form method="post" action="/os/recipes/${itemId}/ingredient" class="grid">
      <div><label>Link to inventory item (optional)</label><select name="inventory_item_id"><option value="">—</option>${raw(invOptions)}</select></div>
      <div><label>Ingredient name</label><input name="name" required placeholder="Watermelon cubes"></div>
      <div><label>Qty</label><input type="number" step="0.01" name="qty" required></div>
      <div><label>Unit</label><input name="unit" value="g" required></div>
      <div><button class="btn small" type="submit">Add ingredient</button></div>
    </form>
    <h4>Steps — in order, with timing</h4>
    <ol>${raw(steps.map((s) => `<li>${esc(s)}</li>`).join("") || "")}</ol>
    <form method="post" action="/os/recipes/${itemId}/steps" class="grid">
      <div class="full"><label>Steps (one per line — order matters)</label><textarea name="steps" rows="7">${steps.join("\n")}</textarea></div>
      <div><label>Prep time (minutes)</label><input type="number" step="0.5" name="prep_minutes" value="${recipe?.prep_minutes ?? ""}"></div>
      <div class="full"><label>Notes</label><input name="notes" value="${recipe?.notes ?? ""}" placeholder="No sugar ever. Regular 300 ml / Large 500 ml."></div>
      <div><button class="btn" type="submit">Save recipe</button></div>
    </form>
  </div>`;
}

// ── SOPs & checklists ──────────────────────────────────────────────
async function sopsPage(msg = ""): Promise<string> {
  const td = today();
  const [checklists, runsTodayRows, sops, history] = await Promise.all([
    all("SELECT * FROM checklists ORDER BY id"),
    all("SELECT checklist_id, COUNT(*) c FROM checklist_runs WHERE run_date = ? GROUP BY checklist_id", td),
    all("SELECT * FROM sops ORDER BY category, title"),
    all(`SELECT r.*, c.name cname, u.name uname FROM checklist_runs r JOIN checklists c ON c.id = r.checklist_id JOIN users u ON u.id = r.user_id ORDER BY r.id DESC LIMIT 20`),
  ]);
  const runsToday = new Map(runsTodayRows.map((r) => [Number(r.checklist_id), Number(r.c)]));
  const checklistItemCount = new Map(checklists.map((c) => [Number(c.id), JSON.parse(String(c.items || "[]")).length]));
  const checklistCards = checklists
    .map((c) => {
      const items: string[] = JSON.parse(String(c.items || "[]"));
      const done = runsToday.has(Number(c.id));
      return h`<div class="card">
      <h3>${c.name} ${done ? raw(`<span class="pill good">done today</span>`) : raw(`<span class="pill warn">pending</span>`)}</h3>
      <p class="muted">${items.length} steps</p>
      <a class="btn small" href="/os/checklists/${Number(c.id)}">Run now</a></div>`;
    })
    .join("");

  const cats = [...new Set(sops.map((s) => String(s.category)))];
  const sopSections = cats
    .map((cat) => h`<h3>${cat}</h3>${raw(sops.filter((s) => s.category === cat).map((s) => h`<details class="card" style="margin-bottom:10px"><summary style="cursor:pointer;font-weight:600;color:var(--maroon)">${s.title}</summary><div style="white-space:pre-wrap;margin-top:10px">${s.content}</div></details>`).join(""))}`)
    .join("");

  const historyRows = history
    .map((r) => {
      const total = checklistItemCount.get(Number(r.checklist_id)) ?? 0;
      const done = JSON.parse(String(r.done_items || "[]")).length;
      return h`<tr><td class="num">${r.run_date}</td><td>${r.cname}</td><td>${r.uname}</td><td class="r num">${done}/${total} ${done < total ? raw(`<span class="pill warn">partial</span>`) : ""}</td><td>${r.note}</td></tr>`;
    })
    .join("");

  return h`
  ${msg ? raw(`<div class="flash">${esc(msg)}</div>`) : ""}
  <h2>Today's checklists — ${td}</h2>
  <div class="cards">${raw(checklistCards)}</div>
  <h2>SOP library</h2>
  ${raw(sopSections)}
  <div class="card"><h3>Add SOP</h3>
  <form method="post" action="/os/sops" class="grid">
    <div><label>Title</label><input name="title" required></div>
    <div><label>Category</label><input name="category" value="Store ops" required></div>
    <div class="full"><label>Content (numbered steps)</label><textarea name="content" rows="6" required></textarea></div>
    <div><button class="btn" type="submit">Save SOP</button></div>
  </form></div>
  <h2>Checklist history</h2>
  <div class="tablewrap"><table><thead><tr><th>Date</th><th>Checklist</th><th>By</th><th class="r">Completed</th><th>Note</th></tr></thead><tbody>
  ${raw(historyRows || `<tr><td colspan="5" class="muted">No runs yet.</td></tr>`)}
  </tbody></table></div>`;
}

async function checklistRunPage(id: number): Promise<string> {
  const c = await get("SELECT * FROM checklists WHERE id = ?", id);
  if (!c) return "<p>Checklist not found.</p>";
  const items: string[] = JSON.parse(String(c.items || "[]"));
  return h`
  <p><a href="/os/sops">← SOPs & checklists</a></p>
  <div class="card" style="max-width:680px">
    <h3>${c.name} — ${today()}</h3>
    <form method="post" action="/os/checklists/${id}">
      ${raw(items.map((item, i) => `<label style="display:flex;gap:10px;align-items:flex-start;font-weight:400;color:var(--ink);padding:7px 0;border-bottom:1px solid var(--line)"><input type="checkbox" name="item" value="${i}" style="width:auto;margin-top:3px">${esc(item)}</label>`).join(""))}
      <div style="margin-top:12px"><label>Note (anything off?)</label><input name="note"></div>
      <button class="btn" type="submit" style="margin-top:12px">Submit checklist</button>
    </form>
  </div>`;
}

export const osMenuRoutes: Route[] = [
  ["GET", /^\/os\/menu$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Menu & recipes", await menuHome(), user, "/os/menu"));
  }],
  ["POST", /^\/os\/menu\/item$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    await run("INSERT INTO menu_items (category_id, name, description, price_regular, price_large) VALUES (?, ?, ?, ?, ?)",
      Number(f.get("category_id")), (f.get("name") ?? "").trim(), (f.get("description") ?? "").trim(),
      Number(f.get("price_regular")) || 0, f.get("price_large") ? Number(f.get("price_large")) : null);
    await audit(user.id, "menu.item.add", "menu_items", f.get("name") ?? "");
    redirect(res, "/os/menu");
  }],
  ["POST", /^\/os\/menu\/toggle$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    await run("UPDATE menu_items SET active = 1 - active WHERE id = ?", Number(f.get("id")));
    await audit(user.id, "menu.item.toggle", "menu_items", `#${f.get("id")}`);
    redirect(res, "/os/menu");
  }],

  ["GET", /^\/os\/recipes\/(\d+)$/, async (req, res, p) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Recipe", await recipePage(Number(p[0])), user, "/os/menu"));
  }],
  ["POST", /^\/os\/recipes\/(\d+)\/steps$/, async (req, res, p) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const itemId = Number(p[0]);
    const f = await readForm(req);
    const steps = (f.get("steps") ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
    const recipe = await get("SELECT id FROM recipes WHERE menu_item_id = ?", itemId);
    if (recipe) {
      await run("UPDATE recipes SET steps = ?, prep_minutes = ?, notes = ? WHERE id = ?", JSON.stringify(steps), f.get("prep_minutes") ? Number(f.get("prep_minutes")) : null, (f.get("notes") ?? "").trim(), Number(recipe.id));
    } else {
      await run("INSERT INTO recipes (menu_item_id, steps, prep_minutes, notes) VALUES (?, ?, ?, ?)", itemId, JSON.stringify(steps), f.get("prep_minutes") ? Number(f.get("prep_minutes")) : null, (f.get("notes") ?? "").trim());
    }
    await audit(user.id, "recipe.save", "recipes", `menu item #${itemId}`);
    redirect(res, `/os/recipes/${itemId}`);
  }],
  ["POST", /^\/os\/recipes\/(\d+)\/ingredient$/, async (req, res, p) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const itemId = Number(p[0]);
    const f = await readForm(req);
    let recipe = await get("SELECT id FROM recipes WHERE menu_item_id = ?", itemId);
    if (!recipe) {
      await run("INSERT INTO recipes (menu_item_id) VALUES (?)", itemId);
      recipe = await get("SELECT id FROM recipes WHERE menu_item_id = ?", itemId);
    }
    await run("INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, name, qty, unit) VALUES (?, ?, ?, ?, ?)",
      Number(recipe!.id), f.get("inventory_item_id") ? Number(f.get("inventory_item_id")) : null,
      (f.get("name") ?? "").trim(), Number(f.get("qty")) || 0, (f.get("unit") ?? "g").trim());
    await audit(user.id, "recipe.ingredient.add", "recipe_ingredients", `menu item #${itemId}: ${f.get("name")}`);
    redirect(res, `/os/recipes/${itemId}`);
  }],
  ["POST", /^\/os\/recipes\/(\d+)\/ing-del$/, async (req, res, p) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const f = await readForm(req);
    await run("DELETE FROM recipe_ingredients WHERE id = ?", Number(f.get("id")));
    await audit(user.id, "recipe.ingredient.remove", "recipe_ingredients", `#${f.get("id")}`);
    redirect(res, `/os/recipes/${Number(p[0])}`);
  }],

  ["GET", /^\/os\/sops$/, async (req, res, _p, url) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("SOPs & checklists", await sopsPage(url.searchParams.get("msg") ?? ""), user, "/os/sops"));
  }],
  ["POST", /^\/os\/sops$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const f = await readForm(req);
    if ((f.get("title") ?? "").trim()) {
      await run("INSERT INTO sops (title, category, content) VALUES (?, ?, ?)", (f.get("title") ?? "").trim(), (f.get("category") ?? "Store ops").trim(), (f.get("content") ?? "").trim());
      await audit(user.id, "sop.add", "sops", f.get("title") ?? "");
    }
    redirect(res, "/os/sops");
  }],

  ["GET", /^\/os\/checklists\/(\d+)$/, async (req, res, p) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Run checklist", await checklistRunPage(Number(p[0])), user, "/os/sops"));
  }],
  ["POST", /^\/os\/checklists\/(\d+)$/, async (req, res, p) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const id = Number(p[0]);
    const f = await readForm(req);
    const done = f.getAll("item").map(Number);
    await run("INSERT INTO checklist_runs (checklist_id, store_id, user_id, run_date, done_items, note) VALUES (?, ?, ?, ?, ?, ?)",
      id, user.store_id ?? 1, user.id, today(), JSON.stringify(done), (f.get("note") ?? "").trim());
    const c = await get("SELECT name, items FROM checklists WHERE id = ?", id);
    const total = JSON.parse(String(c?.items || "[]")).length;
    await audit(user.id, "checklist.run", "checklist_runs", `${c?.name}: ${done.length}/${total}`);
    redirect(res, "/os/sops?msg=" + encodeURIComponent(`${c?.name} submitted — ${done.length}/${total} steps done.`));
  }],
];
