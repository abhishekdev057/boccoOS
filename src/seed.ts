/**
 * Seed: Bocco menu (from the printed menu card), add-ons, inventory items with
 * yields, budget heads, checklists, SOPs, policies, pass plans, users & store.
 * Idempotent — each block only runs when its table is empty.
 */
import { all, ensureSchema, get, run } from "./db.js";
import { hashPassword } from "./auth.js";

await ensureSchema();

// One round trip for every table's emptiness check, instead of one each.
const SEED_TABLES = [
  "stores", "users", "menu_categories", "addons", "inventory_items", "recipes",
  "sops", "checklists", "budget_heads", "policies", "compliance_items", "pass_plans",
];
const counts = await all(SEED_TABLES.map((t) => `SELECT '${t}' AS t, COUNT(*) AS c FROM ${t}`).join(" UNION ALL "));
const emptyTables = new Set(counts.filter((r) => Number(r.c) === 0).map((r) => String(r.t)));
function empty(table: string): boolean {
  return emptyTables.has(table);
}

// ── Store & users ───────────────────────────────────────────────────
if (empty("stores")) {
  await run("INSERT INTO stores (name, address) VALUES (?, ?)", "Bocco — Outlet 1", "Jaipur, Rajasthan");
  console.log("Seeded store: Bocco — Outlet 1");
}

if (empty("users")) {
  const storeId = Number((await get("SELECT id FROM stores LIMIT 1"))!.id);
  const defaultPass = hashPassword("bocco@123");
  const users: Array<[string, string, string]> = [
    ["Admin One", "admin1@bocco.in", "ADMIN"],
    ["Admin Two", "admin2@bocco.in", "ADMIN"],
    ["Staff One", "staff1@bocco.in", "STAFF"],
    ["Staff Two", "staff2@bocco.in", "STAFF"],
  ];
  for (const [name, email, role] of users) {
    await run("INSERT INTO users (name, email, pass_hash, role, store_id) VALUES (?, ?, ?, ?, ?)", name, email, defaultPass, role, storeId);
  }
  console.log("Seeded users (password: bocco@123 — change after first login): " + users.map((u) => u[1]).join(", "));
}

// ── Menu (from the Bocco menu card) ────────────────────────────────
if (empty("menu_categories")) {
  const cats: Array<[string, Array<[string, string, number | null, number | null]>]> = [
    ["Cold press juices", [
      ["Watermelon", "", 119, 149],
      ["Orange / Mosambi", "", 149, 189],
      ["Pineapple", "", 149, 189],
      ["Pomegranate", "", 169, 199],
      ["Mix of any", "", 149, 189],
      ["ABC juice", "Apple, beetroot, carrot", 149, 189],
      ["Detox", "Cucumber, beetroot, spinach, pineapple", 149, 189],
      ["Immunity", "Orange, pineapple, ginger, lemon, amla", 159, 199],
    ]],
    ["Smoothies", [
      ["Banana", "", 139, null],
      ["Mango", "", 149, null],
      ["Chikoo", "", 149, null],
      ["Papaya", "", 139, null],
      ["Strawberry + Banana", "", 159, null],
      ["Mix of any", "", 149, null],
    ]],
    ["Fruit bowls", [
      ["Regular bowl", "3 fruits · 1 crunchy", 150, null],
      ["Large bowl", "5 fruits · 1 crunchy · 1 drizzle", 200, null],
    ]],
    ["Shakes", [
      ["Banana shake", "", 129, null],
      ["Mango shake", "", 139, null],
      ["Chikoo shake", "", 139, null],
      ["Oreo shake", "", 129, null],
      ["Badam shake", "", 159, null],
      ["Fruit custard", "", 159, null],
    ]],
    ["Specials", [
      ["Lemonade", "", 50, null],
      ["Energy booster", "Gond katira, chia seeds, dry fruits, seeds", 150, null],
      ["BoccoBerry ice cream", "", 100, null],
      ["Bocco cold brew coffee", "", 150, null],
    ]],
  ];
  let sort = 0;
  for (const [catName, items] of cats) {
    await run("INSERT INTO menu_categories (name, sort) VALUES (?, ?)", catName, sort++);
    const catId = Number((await get("SELECT id FROM menu_categories WHERE name = ?", catName))!.id);
    for (const [name, desc, reg, large] of items) {
      await run("INSERT INTO menu_items (category_id, name, description, price_regular, price_large) VALUES (?, ?, ?, ?, ?)", catId, name, desc, reg, large);
    }
  }
  console.log("Seeded menu: 5 categories");
}

if (empty("addons")) {
  const groups: Array<[string, Array<[string, number]>]> = [
    ["Juice add-ons", [["Honey", 30], ["Protein powder", 50], ["Coconut water", 40]]],
    ["Smoothie add-ons", [["Ice cream", 30], ["Dry fruits", 50], ["Roasted seeds", 30], ["Honey", 30], ["Nutella", 30], ["Protein powder", 50], ["Peanut butter", 30]]],
    ["Fruit bowl add-ons", [["Dry fruits", 50], ["Roasted seeds", 30], ["Granola", 30], ["Oreo", 20], ["Coconut flakes", 20], ["Peanut butter", 30], ["Nutella", 30], ["Honey", 30], ["Whipped cream", 30], ["Smoothie base (berry/mango/banana/papaya)", 50]]],
  ];
  for (const [group, items] of groups) for (const [name, price] of items) await run("INSERT INTO addons (group_name, name, price) VALUES (?, ?, ?)", group, name, price);
  console.log("Seeded add-ons");
}

// ── Inventory items with yield % and par levels ────────────────────
if (empty("inventory_items")) {
  const items: Array<[string, string, number, number, string]> = [
    // name, unit, yield %, par level, storage
    ["Watermelon", "kg", 55, 15, "Cool dry area; refrigerate cut fruit, use within 24h"],
    ["Orange", "kg", 45, 10, "Room temp up to 2 days, then refrigerate"],
    ["Mosambi", "kg", 42, 10, "Room temp up to 2 days, then refrigerate"],
    ["Pineapple", "kg", 50, 8, "Ripen at room temp; refrigerate once cut"],
    ["Pomegranate", "kg", 55, 6, "Cool dry area; deseed fresh daily"],
    ["Apple", "kg", 85, 5, "Refrigerate"],
    ["Beetroot", "kg", 80, 4, "Refrigerate in crisper"],
    ["Carrot", "kg", 82, 4, "Refrigerate in crisper"],
    ["Cucumber", "kg", 85, 4, "Refrigerate"],
    ["Spinach", "kg", 75, 2, "Wash, dry, refrigerate; use within 2 days"],
    ["Banana", "dozen", 65, 6, "Room temp, away from other fruit"],
    ["Mango", "kg", 65, 8, "Ripen at room temp"],
    ["Chikoo", "kg", 75, 4, "Room temp until ripe"],
    ["Papaya", "kg", 65, 6, "Ripen at room temp; refrigerate once cut"],
    ["Strawberry", "box", 90, 4, "Refrigerate immediately; very perishable"],
    ["Kiwi", "pc", 80, 12, "Refrigerate"],
    ["Grapes", "kg", 95, 3, "Refrigerate"],
    ["Lemon", "kg", 90, 2, "Room temp"],
    ["Ginger", "kg", 85, 1, "Cool dry area"],
    ["Amla", "kg", 85, 1, "Refrigerate"],
    ["Milk", "litre", 100, 10, "Refrigerate at 4°C"],
    ["Curd", "kg", 100, 3, "Refrigerate at 4°C"],
    ["Ice cream (vanilla)", "litre", 100, 4, "Freezer −18°C"],
    ["Dry fruits mix", "kg", 100, 2, "Airtight container, cool dry area"],
    ["Roasted seeds mix", "kg", 100, 1.5, "Airtight container"],
    ["Granola", "kg", 100, 1.5, "Airtight container"],
    ["Chia seeds", "kg", 100, 1, "Airtight container"],
    ["Gond katira", "kg", 100, 1, "Airtight container; soak before use"],
    ["Honey", "kg", 100, 2, "Room temp, away from sunlight"],
    ["Peanut butter", "kg", 100, 1.5, "Room temp"],
    ["Nutella", "kg", 100, 1.5, "Room temp"],
    ["Protein powder", "kg", 100, 1, "Airtight, cool dry area"],
    ["Coconut water", "pc", 100, 12, "Room temp"],
    ["Coconut flakes", "kg", 100, 1, "Airtight container"],
    ["Oreo", "packet", 100, 10, "Room temp"],
    ["Badam", "kg", 100, 1.5, "Airtight container"],
    ["Custard powder", "kg", 100, 1, "Airtight container"],
    ["Whipped cream", "litre", 100, 2, "Refrigerate"],
    ["Cold brew coffee concentrate", "litre", 100, 3, "Refrigerate; use within 7 days"],
    ["Sugar", "kg", 100, 5, "Airtight container"],
    ["Ice", "kg", 100, 20, "Freezer"],
    ["Cups & lids (300ml)", "pc", 100, 200, "Dry storage"],
    ["Cups & lids (500ml)", "pc", 100, 150, "Dry storage"],
    ["Bowls + spoons", "pc", 100, 150, "Dry storage"],
    ["Straws", "pc", 100, 300, "Dry storage"],
  ];
  for (const [name, unit, yieldPct, par, storage] of items) {
    await run("INSERT INTO inventory_items (name, unit, yield_pct, par_level, storage_notes) VALUES (?, ?, ?, ?, ?)", name, unit, yieldPct, par, storage);
  }
  console.log(`Seeded ${items.length} inventory items`);
}

// ── Sample recipes (editable templates) ────────────────────────────
if (empty("recipes")) {
  const seedRecipe = async (itemName: string, prepMin: number, ingredients: Array<[string, number, string]>, steps: string[], notes = "") => {
    const item = await get("SELECT id FROM menu_items WHERE name = ?", itemName);
    if (!item) return;
    await run("INSERT INTO recipes (menu_item_id, steps, prep_minutes, notes) VALUES (?, ?, ?, ?)", Number(item.id), JSON.stringify(steps), prepMin, notes);
    const recipeId = Number((await get("SELECT id FROM recipes WHERE menu_item_id = ?", Number(item.id)))!.id);
    for (const [name, qty, unit] of ingredients) {
      const inv = await get("SELECT id FROM inventory_items WHERE name = ?", name);
      await run("INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, name, qty, unit) VALUES (?, ?, ?, ?, ?)", recipeId, inv ? Number(inv.id) : null, name, qty, unit);
    }
  };
  await seedRecipe("Watermelon", 4, [["Watermelon", 450, "g (usable cubes)"], ["Ice", 50, "g"]], [
    "Take 450 g chilled watermelon cubes (seedless side of the cut).",
    "Cold-press through the juicer — do not add water or sugar.",
    "Skim the light foam off the top with a spoon.",
    "Pour into a 300 ml cup (regular) — fill to the brim; large: 500 ml with 700 g cubes.",
    "Lid, straw, serve within 5 minutes of pressing.",
  ], "No sugar ever in cold press juices. Regular 300 ml / Large 500 ml.");
  await seedRecipe("Banana", 3, [["Banana", 2, "pc"], ["Milk", 200, "ml"], ["Honey", 10, "g"], ["Ice", 40, "g"]], [
    "Peel 2 ripe bananas, break into chunks.",
    "Add to blender with 200 ml chilled milk and 10 g honey.",
    "Blend 45–60 seconds until completely smooth.",
    "Pour into 400 ml smoothie cup, no gaps at the top.",
    "Serve immediately; offer add-ons before billing.",
  ]);
  await seedRecipe("Regular bowl", 5, [["Watermelon", 120, "g (cubes)"], ["Papaya", 120, "g (cubes)"], ["Banana", 1, "pc (sliced)"], ["Roasted seeds mix", 15, "g"]], [
    "Pick the 3 freshest fruits of the day (default: watermelon, papaya, banana).",
    "Cut fresh — never use cubes older than 4 hours.",
    "Arrange in sections, do not mix, colours alternating.",
    "Top with 1 crunchy (roasted seeds by default).",
    "Serve with fork + tissue; suggest a drizzle add-on.",
  ], "Swap fruits by season and stock; keep 3 distinct colours.");
  console.log("Seeded 3 sample recipes");
}

// ── SOPs ────────────────────────────────────────────────────────────
if (empty("sops")) {
  const sops: Array<[string, string, string]> = [
    ["Fruit washing", "Hygiene", "1. Rinse all fruit under running water on arrival.\n2. Soak leafy greens and berries in salt water for 5 minutes, rinse again.\n3. Air-dry on the drying rack — never wipe with the counter cloth.\n4. Move washed fruit to the 'washed' crates only. Unwashed fruit never enters the prep area."],
    ["Cutting & prep", "Hygiene", "1. Wash hands + gloves on. Sanitise the board between different fruits.\n2. Use the colour-coded boards (red: fruit, green: veg).\n3. Cut only what the next 3–4 hours needs; label every container with fruit name + time.\n4. Cutting waste goes to the green bin — weigh and log it in Inventory → Wastage before disposal."],
    ["Storage & FIFO", "Inventory", "1. New stock goes BEHIND old stock, always (first in, first out).\n2. Cut fruit: airtight containers, dated labels, top shelf of the display fridge, max 24 hours.\n3. Milk/curd at 4°C, ice cream at −18°C — check and note fridge temps at opening and closing.\n4. Dry items in airtight containers away from the wet area."],
    ["Leftovers at closing", "Inventory", "1. Whole uncut fruit: back to storage after quality check.\n2. Cut fruit still within 24h: 'use first' shelf for tomorrow's opening — top priority in bowls.\n3. Anything past window or doubtful: weigh, log in Wastage with reason 'expiry', discard.\n4. Never carry cut fruit past 24 hours. When in doubt, throw it out — and log it."],
    ["What & when to order", "Inventory", "1. At closing, open Inventory → Closing order list — it compares stock to par levels.\n2. Order perishables (fruits, milk) daily for next-morning delivery; dry goods twice a week.\n3. Check tomorrow's Golden Pass production list before finalising quantities.\n4. Note today's mandi rates in Daily prices when the goods arrive."],
    ["Billing & day close", "Store ops", "1. Every sale goes through the Pine Labs machine — no exceptions, no verbal orders.\n2. At day end, export the day's orders CSV from Pine Labs.\n3. Upload the CSV in OS → Orders → Import. Check the totals match the machine summary.\n4. Complete the Closing checklist before locking up."],
  ];
  for (const [title, cat, content] of sops) await run("INSERT INTO sops (title, category, content) VALUES (?, ?, ?)", title, cat, content);
  console.log("Seeded SOPs");
}

// ── Checklists ──────────────────────────────────────────────────────
if (empty("checklists")) {
  const lists: Array<[string, string, string[]]> = [
    ["Opening checklist", "opening", [
      "Unlock, lights, and AC/fans on; signage board out",
      "Check fridge & freezer temperatures (log if out of range)",
      "Wash hands; aprons, caps and gloves on",
      "Sanitise counters, boards, knives, juicer and blender parts",
      "Quality-check yesterday's 'use first' shelf; discard & log anything doubtful",
      "Receive and weigh morning fruit delivery; enter purchases in OS",
      "Wash new fruit as per SOP; start prep for display",
      "Fill display: bowls fruit, garnish, add-on jars topped up",
      "Pine Labs machine on and test bill printed",
      "Cash float counted and noted",
    ]],
    ["Closing checklist", "closing", [
      "Last order cut-off announced; machine day-end summary printed",
      "Export day's orders CSV from Pine Labs and upload in OS → Orders",
      "Leftovers handled as per SOP; wastage weighed and logged",
      "Closing stock counted for fast-moving items; entered in OS",
      "Closing order list reviewed; tomorrow's purchase order placed",
      "Juicer, blender fully dismantled, washed, sanitised, air-drying",
      "Counters, boards, sinks scrubbed; floors swept and mopped",
      "Bins emptied, liners replaced",
      "Fridge temps checked; ice cream freezer lid sealed",
      "Cash counted and tallied against machine total; lights off, lock up",
    ]],
    ["Deep cleaning checklist", "deep_cleaning", [
      "Empty and defrost display fridge; wash trays and glass",
      "Freezer emptied, defrosted, cleaned",
      "Juicer & blender deep-clean including gaskets and blades",
      "Descale water filter/RO as per schedule",
      "Walls, shelves and storage racks wiped and sanitised",
      "Drains flushed with hot water + cleaner",
      "Exhaust/fan blades cleaned",
      "Pest check: corners, storage, behind fridges — report any signs",
      "Dry storage reorganised, expired items removed and logged",
    ]],
    ["Audit checklist", "audit", [
      "Cash in drawer matches OS + machine records",
      "Physical stock count matches OS stock for 10 random items",
      "All fridge temperature logs complete for the week",
      "Cut-fruit containers all labelled and within 24h window",
      "Staff grooming and hygiene as per policy",
      "FSSAI display, licences and fire extinguisher in place and in date",
      "Wastage log entries look genuine (spot-check 3 days)",
      "Checklist completion rate reviewed for the week",
    ]],
  ];
  for (const [name, kind, items] of lists) await run("INSERT INTO checklists (name, kind, items) VALUES (?, ?, ?)", name, kind, JSON.stringify(items));
  console.log("Seeded 4 checklists");
}

// ── Budget heads ────────────────────────────────────────────────────
if (empty("budget_heads")) {
  const heads: Array<[string, number, number]> = [
    ["Raw material", 60000, 0],
    ["Rent", 25000, 1],
    ["Salaries", 45000, 1],
    ["Electricity", 6000, 0],
    ["Maintenance", 4000, 0],
    ["Packaging", 8000, 0],
    ["Marketing", 5000, 0],
    ["Miscellaneous", 3000, 0],
  ];
  for (const [name, limit, fixed] of heads) await run("INSERT INTO budget_heads (name, monthly_limit, is_fixed) VALUES (?, ?, ?)", name, limit, fixed);
  console.log("Seeded budget heads (limits are editable in Accounts → Budgets)");
}

// ── Policies ────────────────────────────────────────────────────────
if (empty("policies")) {
  const policies: Array<[string, string]> = [
    ["Attendance & shifts", "Shift timing as per roster. Mark attendance in the OS at start and end of shift. More than 15 minutes late twice a week counts as a half day. Swaps need admin approval a day before."],
    ["Weekly off & leave", "One weekly off per staff member as per roster. Casual leave with 2 days notice, subject to coverage. No-show without informing = leave without pay."],
    ["Hygiene & grooming", "Clean uniform, cap and apron every shift. Nails trimmed, no loose jewellery on prep hands. Hand wash every hour and after every cash handling. Illness (fever/cough/skin) must be reported — no fruit handling that day."],
    ["Cash & billing", "Every sale must be billed on the machine. Staff never edits or deletes bills — flag mistakes to admin. Cash drawer tallied at open and close by the person on shift."],
  ];
  for (const [title, content] of policies) await run("INSERT INTO policies (title, content) VALUES (?, ?)", title, content);
  console.log("Seeded policies");
}

// ── Compliance ──────────────────────────────────────────────────────
if (empty("compliance_items")) {
  const items: Array<[string, string, string, string]> = [
    ["FSSAI registration", "licence", "yearly", ""],
    ["GST return filing", "tax", "monthly", ""],
    ["Fire extinguisher refill", "safety", "yearly", ""],
    ["Pest control service", "safety", "quarterly", ""],
    ["Water quality test (RO)", "safety", "half_yearly", ""],
    ["Trade licence renewal", "licence", "yearly", ""],
  ];
  for (const [name, cat, freq, due] of items) await run("INSERT INTO compliance_items (name, category, frequency, next_due) VALUES (?, ?, ?, ?)", name, cat, freq, due || null);
  console.log("Seeded compliance items (set due dates in Compliance)");
}

// ── Golden Pass plans ───────────────────────────────────────────────
if (empty("pass_plans")) {
  await run("INSERT INTO pass_plans (name, period, price, description) VALUES (?, ?, ?, ?)", "Golden Pass — Weekly", "weekly", 999, "1 fresh juice, bowl or smoothie every day for 7 days (~₹143/day).");
  await run("INSERT INTO pass_plans (name, period, price, description) VALUES (?, ?, ?, ?)", "Golden Pass — Monthly", "monthly", 3499, "1 fresh item every day for 30 days. Price editable in OS → Golden Pass.");
  console.log("Seeded Golden Pass plans");
}

console.log("Seed complete.");
