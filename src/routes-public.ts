/** Public website: home, menu, Golden Pass marketing + customer account area. */
import path from "node:path";
import { all, get, run, saveUpload } from "./db.js";
import { audit, createSession, currentUser, destroySession, hashPassword, requireCustomer, verifyPassword } from "./auth.js";
import { esc, h, money, publicLayout, raw, readForm, readMultipart, redirect, send, today } from "./util.js";
import type { Route } from "./server.js";

// ── Pages ───────────────────────────────────────────────────────────
function homePage(): string {
  return h`
<div class="hero"><div class="section">
  <h1>Your daily dose of fruits. Sorted.</h1>
  <p>Cold press juices, smoothies and fruit bowls — 100% natural, cold pressed, nutrition packed. Fresh every morning at your neighbourhood Bocco.</p>
  <p style="margin-top:22px"><a class="btn" href="/menu">See the menu</a> &nbsp; <a class="btn" style="background:var(--amber);color:var(--maroon)" href="/golden-pass">Get the Golden Pass</a></p>
</div></div>
<section class="section">
  <h2>Why bocco</h2>
  <div class="cards">
    <div class="card"><h3>100% natural</h3><p>No added sugar in our cold press juices. Ever. Just fruit, pressed cold to keep the nutrition in.</p></div>
    <div class="card"><h3>Cold pressed</h3><p>Slow pressing, no heat, no oxidation — the vitamins arrive in your cup, not in the air.</p></div>
    <div class="card"><h3>Nutrition packed</h3><p>Bowls and smoothies built around real fruit, seeds and nuts. Add-ons that add up to something.</p></div>
  </div>
</section>
<section class="section">
  <h2>Bocco Golden Pass</h2>
  <div class="card" style="border-left:4px solid var(--amber)">
    <p><strong>A subscription for your better health.</strong> One fresh juice, bowl or smoothie every day — a new item daily, tuned to your vitamins and immunity. Starts at ${money(999)}/week (~₹143/day).</p>
    <p><a class="btn" href="/golden-pass">Know more & subscribe</a></p>
  </div>
</section>`;
}

async function menuPage(): Promise<string> {
  const cats = await all("SELECT * FROM menu_categories ORDER BY sort");
  const sections = (
    await Promise.all(
      cats.map(async (c) => {
        const items = await all("SELECT * FROM menu_items WHERE category_id = ? AND active = 1 ORDER BY id", Number(c.id));
        const rows = items
          .map(
            (i) => h`<tr><td><strong>${i.name}</strong>${i.description ? raw(`<br><span class="muted">${esc(i.description)}</span>`) : ""}</td>
            <td class="r money">${money(i.price_regular)}${i.price_large ? raw(` <span class="muted">/ ${esc(money(i.price_large))}</span>`) : ""}</td></tr>`,
          )
          .join("");
        return h`<h2>${c.name}</h2><div class="tablewrap"><table><thead><tr><th>Item</th><th class="r">Regular${raw(" / Large")}</th></tr></thead><tbody>${raw(rows)}</tbody></table></div>`;
      }),
    )
  ).join("");
  const addons = await all("SELECT * FROM addons ORDER BY group_name, id");
  const groups = [...new Set(addons.map((a) => String(a.group_name)))];
  const addonCards = groups
    .map((g) => {
      const list = addons
        .filter((a) => a.group_name === g)
        .map((a) => h`<tr><td>${a.name}</td><td class="r money">${money(a.price)}</td></tr>`)
        .join("");
      return h`<div class="card"><h3>${g}</h3><table><tbody>${raw(list)}</tbody></table></div>`;
    })
    .join("");
  return h`<section class="section"><h1>Menu</h1><p class="muted">100% natural · cold pressed · nutrition packed</p>${raw(sections)}
  <h2>Add-ons</h2><div class="cards">${raw(addonCards)}</div></section>`;
}

async function passPage(loggedIn: boolean): Promise<string> {
  const plans = await all("SELECT * FROM pass_plans WHERE active = 1 ORDER BY price");
  const planCards = plans
    .map(
      (p) => h`<div class="card" style="border-top:4px solid var(--amber)">
      <h3>${p.name}</h3>
      <p style="font-family:Poppins;font-size:30px;font-weight:600;color:var(--maroon)" class="money">${money(p.price)}<span class="muted" style="font-size:14px"> / ${p.period === "weekly" ? "week" : "month"}</span></p>
      <p class="muted">${p.description}</p>
      <p><a class="btn" href="${loggedIn ? `/account/subscribe?plan=${p.id}` : "/account/signup"}">Subscribe</a></p>
    </div>`,
    )
    .join("");
  return h`
<div class="hero"><div class="section">
  <h1>Bocco Golden Pass</h1>
  <p>A subscription for your better health. Get one fresh juice, bowl or smoothie every day — a new item daily, with the right add-ons to fix your vitamins and boost immunity.</p>
</div></div>
<section class="section">
  <div class="cards">
    <div class="card"><h3>Subscribe</h3><p>Weekly or monthly plan. Pause or skip a day when you need to.</p></div>
    <div class="card"><h3>Tell us about you</h3><p>Set your preferences and upload your health checkup report — we build your plan around what your body needs.</p></div>
    <div class="card"><h3>New item daily</h3><p>Juice, bowl or smoothie — planned for the week, prepared fresh. Pick up at the store or get it delivered.</p></div>
  </div>
  <h2>Plans</h2>
  <div class="cards">${raw(planCards)}</div>
  <p class="muted">Online payment is coming soon — for now, subscribe here and pay at the store or via UPI link we send you.</p>
</section>`;
}

// ── Customer account ───────────────────────────────────────────────
async function accountPage(user: { id: number; name: string }): Promise<string> {
  const subs = await all(
    `SELECT s.*, p.name AS plan_name, p.period, p.price FROM subscriptions s JOIN pass_plans p ON p.id = s.plan_id
     WHERE s.user_id = ? ORDER BY s.id DESC`,
    user.id,
  );
  const subsHtml = subs.length
    ? subs
        .map((s) => {
          const prefs = JSON.parse(String(s.preferences || "{}"));
          return h`<div class="card" style="margin-bottom:14px">
        <h3>${s.plan_name} <span class="pill ${s.status === "active" ? "good" : ""}">${s.status}</span></h3>
        <p class="muted">${s.start_date} → ${s.end_date} · ${money(s.price)}</p>
        ${s.ai_plan_status === "approved" ? raw(`<h4>Your plan this week</h4><pre style="white-space:pre-wrap;font-family:Inter,sans-serif;background:var(--gray);padding:12px;border-radius:10px">${esc(String(s.ai_plan))}</pre>`) : raw(`<p class="muted">Your personalised plan is being prepared by our team.</p>`)}
        <details><summary>Preferences & health report</summary>
        <form method="post" action="/account/preferences" enctype="multipart/form-data" class="grid" style="margin-top:10px">
          <input type="hidden" name="subscription_id" value="${s.id}">
          <div><label>Likes</label><input name="likes" value="${prefs.likes ?? ""}" placeholder="mango, pomegranate"></div>
          <div><label>Dislikes</label><input name="dislikes" value="${prefs.dislikes ?? ""}" placeholder="papaya"></div>
          <div><label>Allergies</label><input name="allergies" value="${prefs.allergies ?? ""}" placeholder="nuts, lactose"></div>
          <div><label>Goal</label><select name="goal">${raw(["general fitness", "immunity", "weight management", "energy", "skin & hair"].map((g) => `<option ${prefs.goal === g ? "selected" : ""}>${g}</option>`).join(""))}</select></div>
          <div><label>Pickup or delivery</label><select name="delivery"><option ${prefs.delivery === "pickup" ? "selected" : ""} value="pickup">Pick up at store</option><option ${prefs.delivery === "delivery" ? "selected" : ""} value="delivery">Deliver (office/home)</option></select></div>
          <div><label>Health checkup report (PDF/photo)</label><input type="file" name="report" accept=".pdf,image/*"></div>
          ${s.health_report_file ? raw(`<div class="muted full">Report on file: ${esc(String(s.health_report_file))}</div>`) : ""}
          <div><button class="btn" type="submit">Save</button></div>
        </form></details>
      </div>`;
        })
        .join("")
    : `<p>No subscription yet — <a href="/golden-pass">get your Golden Pass</a>.</p>`;
  return h`<section class="section"><h1>My account</h1>
  <p>Hello ${user.name} · <a href="/account/logout">Sign out</a></p>
  <h2>My Golden Pass</h2>${raw(subsHtml)}</section>`;
}

const authForm = (mode: "login" | "signup", error = "") => h`
<section class="section" style="max-width:460px">
  <h1>${mode === "login" ? "Sign in" : "Create your account"}</h1>
  ${error ? raw(`<div class="flash">${esc(error)}</div>`) : ""}
  <form method="post" action="/account/${mode}" class="card" style="display:grid;gap:12px">
    ${mode === "signup" ? raw(`<div><label>Name</label><input name="name" required></div><div><label>Phone</label><input name="phone" required pattern="[0-9+ ]{10,}"></div>`) : ""}
    <div><label>Email</label><input type="email" name="email" required></div>
    <div><label>Password</label><input type="password" name="password" required minlength="6"></div>
    <button class="btn" type="submit">${mode === "login" ? "Sign in" : "Sign up"}</button>
    <p class="muted">${mode === "login" ? raw(`New here? <a href="/account/signup">Create an account</a>`) : raw(`Already have an account? <a href="/account/login">Sign in</a>`)}</p>
  </form>
</section>`;

// ── Routes ──────────────────────────────────────────────────────────
export const publicRoutes: Route[] = [
  ["GET", /^\/$/, (_req, res) => send(res, 200, publicLayout("Fresh fruit, daily", homePage(), "/"))],
  ["GET", /^\/menu$/, async (_req, res) => send(res, 200, publicLayout("Menu", await menuPage(), "/menu"))],
  ["GET", /^\/golden-pass$/, async (req, res) => {
    const user = await currentUser(req);
    send(res, 200, publicLayout("Golden Pass", await passPage(Boolean(user && user.role === "CUSTOMER")), "/golden-pass"));
  }],

  ["GET", /^\/account$/, async (req, res) => {
    const user = await currentUser(req);
    if (!user) return redirect(res, "/account/login");
    if (user.role !== "CUSTOMER") return redirect(res, "/os");
    send(res, 200, publicLayout("My account", await accountPage(user), "/account"));
  }],
  ["GET", /^\/account\/login$/, (_req, res) => send(res, 200, publicLayout("Sign in", authForm("login")))],
  ["GET", /^\/account\/signup$/, (_req, res) => send(res, 200, publicLayout("Sign up", authForm("signup")))],
  ["GET", /^\/account\/logout$/, async (req, res) => { await destroySession(req, res); redirect(res, "/"); }],

  ["POST", /^\/account\/signup$/, async (req, res) => {
    const f = await readForm(req);
    const email = (f.get("email") ?? "").trim().toLowerCase();
    const name = (f.get("name") ?? "").trim();
    const password = f.get("password") ?? "";
    if (!email || !name || password.length < 6) return send(res, 400, publicLayout("Sign up", authForm("signup", "Please fill all fields (password min 6 characters).")));
    if (await get("SELECT id FROM users WHERE email = ?", email)) return send(res, 409, publicLayout("Sign up", authForm("signup", "That email is already registered — try signing in.")));
    const inserted = await get("INSERT INTO users (name, email, pass_hash, role, phone) VALUES (?, ?, ?, 'CUSTOMER', ?) RETURNING id", name, email, hashPassword(password), (f.get("phone") ?? "").trim());
    const id = Number(inserted!.id);
    await audit(id, "customer.signup", "users", email);
    await createSession(res, id);
    redirect(res, "/golden-pass");
  }],

  ["POST", /^\/account\/login$/, async (req, res) => {
    const f = await readForm(req);
    const email = (f.get("email") ?? "").trim().toLowerCase();
    const user = await get("SELECT * FROM users WHERE email = ? AND active = 1", email);
    if (!user || !verifyPassword(f.get("password") ?? "", String(user.pass_hash))) {
      return send(res, 401, publicLayout("Sign in", authForm("login", "Wrong email or password.")));
    }
    await createSession(res, Number(user.id));
    await audit(Number(user.id), "login", "users", "customer portal");
    redirect(res, user.role === "CUSTOMER" ? "/account" : "/os");
  }],

  ["GET", /^\/account\/subscribe$/, async (req, res, _p, url) => {
    const user = await requireCustomer(req, res);
    if (!user) return;
    const plan = await get("SELECT * FROM pass_plans WHERE id = ? AND active = 1", Number(url.searchParams.get("plan")));
    if (!plan) return redirect(res, "/golden-pass");
    const body = h`<section class="section" style="max-width:560px"><h1>Confirm your Golden Pass</h1>
      <div class="card"><h3>${plan.name}</h3><p class="money" style="font-size:24px;font-family:Poppins;color:var(--maroon)">${money(plan.price)} / ${plan.period === "weekly" ? "week" : "month"}</p>
      <p class="muted">${plan.description}</p>
      <form method="post" action="/account/subscribe"><input type="hidden" name="plan_id" value="${plan.id}">
      <button class="btn" type="submit">Confirm subscription</button></form>
      <p class="muted" style="margin-top:10px">Payment: at the store or via the UPI link we send you. Online payment is coming soon.</p></div></section>`;
    send(res, 200, publicLayout("Subscribe", body));
  }],

  ["POST", /^\/account\/subscribe$/, async (req, res) => {
    const user = await requireCustomer(req, res);
    if (!user) return;
    const f = await readForm(req);
    const plan = await get("SELECT * FROM pass_plans WHERE id = ? AND active = 1", Number(f.get("plan_id")));
    if (!plan) return redirect(res, "/golden-pass");
    const start = today();
    const days = plan.period === "weekly" ? 7 : 30;
    const end = new Date(Date.now() + days * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    await run("INSERT INTO subscriptions (user_id, plan_id, start_date, end_date) VALUES (?, ?, ?, ?)", user.id, Number(plan.id), start, end);
    await audit(user.id, "pass.subscribe", "subscriptions", `${plan.name} ${start}→${end}`);
    redirect(res, "/account");
  }],

  ["POST", /^\/account\/preferences$/, async (req, res) => {
    const user = await requireCustomer(req, res);
    if (!user) return;
    const { fields, files } = await readMultipart(req);
    const subId = Number(fields.get("subscription_id"));
    const sub = await get("SELECT * FROM subscriptions WHERE id = ? AND user_id = ?", subId, user.id);
    if (!sub) return redirect(res, "/account");
    const prefs = {
      likes: fields.get("likes") ?? "",
      dislikes: fields.get("dislikes") ?? "",
      allergies: fields.get("allergies") ?? "",
      goal: fields.get("goal") ?? "",
      delivery: fields.get("delivery") ?? "pickup",
    };
    let reportFile = String(sub.health_report_file ?? "");
    const upload = files.find((x) => x.field === "report" && x.data.length > 0);
    if (upload) {
      const safe = `report-${subId}-${Date.now()}${path.extname(upload.filename).slice(0, 8) || ".bin"}`;
      await saveUpload(safe, upload.data, upload.contentType);
      reportFile = safe;
    }
    await run("UPDATE subscriptions SET preferences = ?, health_report_file = ? WHERE id = ?", JSON.stringify(prefs), reportFile, subId);
    await audit(user.id, "pass.preferences", "subscriptions", `sub #${subId}`);
    redirect(res, "/account");
  }],
];
