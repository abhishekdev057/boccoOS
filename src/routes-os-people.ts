/** Staff management, legal & compliance, Golden Pass operations, CCTV. */
import path from "node:path";
import { all, get, run, saveUpload } from "./db.js";
import { audit, requireOs } from "./auth.js";
import { aiEnabled, draftMealPlan } from "./ai.js";
import { esc, h, money, osLayout, raw, readForm, readMultipart, redirect, send, thisMonth, today } from "./util.js";
import type { Route } from "./server.js";
import { storeOptions } from "./routes-os-core.js";

// ── Staff ───────────────────────────────────────────────────────────
async function staffPage(msg = ""): Promise<string> {
  const td = today();
  const month = thisMonth();
  const [staff, attTodayRows, paidThisMonthRows, presentDaysRows, payments, policies, storeOptionsHtml] = await Promise.all([
    all("SELECT * FROM staff_profiles WHERE active = 1 ORDER BY name"),
    all("SELECT staff_id, status, in_time, out_time FROM attendance WHERE att_date = ?", td),
    all("SELECT staff_id, SUM(amount) s FROM salary_payments WHERE pay_month = ? GROUP BY staff_id", month),
    all("SELECT staff_id, COUNT(*) c FROM attendance WHERE att_date LIKE ? AND status IN ('present','half_day') GROUP BY staff_id", month + "%"),
    all("SELECT sp.*, s.name FROM salary_payments sp JOIN staff_profiles s ON s.id = sp.staff_id ORDER BY sp.id DESC LIMIT 15"),
    all("SELECT * FROM policies ORDER BY id"),
    storeOptions(),
  ]);
  const attToday = new Map(attTodayRows.map((r) => [Number(r.staff_id), r]));
  const paidThisMonth = new Map(paidThisMonthRows.map((r) => [Number(r.staff_id), Number(r.s)]));
  const presentDays = new Map(presentDaysRows.map((r) => [Number(r.staff_id), Number(r.c)]));

  const rows = staff
    .map((s) => {
      const att = attToday.get(Number(s.id));
      const statusSelect = `<form method="post" action="/os/staff/attendance" style="display:flex;gap:6px">
        <input type="hidden" name="staff_id" value="${s.id}">
        <select name="status" style="width:110px">${["present", "absent", "half_day", "leave", "week_off"].map((x) => `<option ${att && att.status === x ? "selected" : ""}>${x}</option>`).join("")}</select>
        <button class="btn small secondary">mark</button></form>`;
      return h`<tr>
      <td><strong>${s.name}</strong><br><span class="muted">${s.role_title} · ${s.phone}</span>${s.kyc_file ? raw(` · <a href="/files/${esc(String(s.kyc_file))}" target="_blank">KYC</a>`) : ""}</td>
      <td class="num">${s.shift_start}–${s.shift_end}<br><span class="muted">off: ${s.weekly_off}</span></td>
      <td>${att ? raw(`<span class="pill ${att.status === "present" ? "good" : att.status === "absent" ? "bad" : ""}">${esc(String(att.status))}</span>`) : raw(`<span class="pill warn">unmarked</span>`)}<br>${raw(statusSelect)}</td>
      <td class="r num">${presentDays.get(Number(s.id)) ?? 0} days</td>
      <td class="r money">${money(s.monthly_salary)}<br><span class="muted">paid ${money(paidThisMonth.get(Number(s.id)) ?? 0)}</span></td>
    </tr>`;
    })
    .join("");

  return h`
  ${msg ? raw(`<div class="flash">${esc(msg)}</div>`) : ""}
  <h2>Team — today (${td})</h2>
  <div class="tablewrap"><table><thead><tr><th>Staff</th><th>Shift</th><th>Attendance today</th><th class="r">Present (${month})</th><th class="r">Salary</th></tr></thead>
  <tbody>${raw(rows || `<tr><td colspan="5" class="muted">No staff profiles yet — add one below.</td></tr>`)}</tbody></table></div>

  <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(340px,1fr))">
    <div class="card"><h3>Add staff member</h3>
      <form method="post" action="/os/staff/add" enctype="multipart/form-data" class="grid">
        <div><label>Name</label><input name="name" required></div>
        <div><label>Phone</label><input name="phone"></div>
        <div><label>Role</label><input name="role_title" placeholder="Store executive"></div>
        <div><label>Monthly salary</label><input type="number" step="100" name="monthly_salary" value="0"></div>
        <div><label>Joining date</label><input type="date" name="joining_date" value="${today()}"></div>
        <div><label>Weekly off</label><select name="weekly_off">${raw(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d) => `<option>${d}</option>`).join(""))}</select></div>
        <div><label>Shift start</label><input type="time" name="shift_start" value="09:00"></div>
        <div><label>Shift end</label><input type="time" name="shift_end" value="21:00"></div>
        <div><label>Store</label><select name="store_id">${raw(storeOptionsHtml)}</select></div>
        <div><label>KYC document (Aadhaar etc.)</label><input type="file" name="kyc" accept=".pdf,image/*"></div>
        <div class="full"><label>KYC notes</label><input name="kyc_notes" placeholder="Aadhaar no, address verified on…"></div>
        <div><button class="btn" type="submit">Add staff</button></div>
      </form></div>
    <div class="card"><h3>Record salary payment</h3>
      <form method="post" action="/os/staff/pay" class="grid">
        <div><label>Staff</label><select name="staff_id">${raw(staff.map((s) => `<option value="${s.id}">${esc(String(s.name))}</option>`).join(""))}</select></div>
        <div><label>Month</label><input type="month" name="pay_month" value="${month}"></div>
        <div><label>Amount</label><input type="number" step="100" name="amount" required></div>
        <div><label>Paid on</label><input type="date" name="paid_on" value="${today()}"></div>
        <div class="full"><label>Notes</label><input name="notes" placeholder="advance / full & final / incentive"></div>
        <div><button class="btn" type="submit">Record payment</button></div>
      </form>
      <h4>Recent payments</h4>
      <table><tbody>${raw(payments.map((p) => h`<tr><td>${p.name}</td><td class="num">${p.pay_month}</td><td class="r money">${money(p.amount)}</td><td class="num">${p.paid_on}</td></tr>`).join("") || `<tr><td class="muted">None yet.</td></tr>`)}</tbody></table></div>
  </div>

  <h2>Policies</h2>
  ${raw(policies.map((p) => h`<details class="card" style="margin-bottom:10px"><summary style="cursor:pointer;font-weight:600;color:var(--maroon)">${p.title}</summary><div style="white-space:pre-wrap;margin-top:10px">${p.content}</div></details>`).join(""))}`;
}

// ── Compliance ─────────────────────────────────────────────────────
async function compliancePage(): Promise<string> {
  const items = await all("SELECT * FROM compliance_items WHERE active = 1 ORDER BY CASE WHEN next_due IS NULL THEN 1 ELSE 0 END, next_due");
  const td = today();
  const rows = items
    .map((i) => {
      const due = i.next_due ? String(i.next_due) : "";
      const overdue = due && due < td;
      const soon = due && !overdue && due <= new Date(Date.now() + 15 * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      return h`<tr>
      <td><strong>${i.name}</strong><br><span class="muted">${i.category} · ${String(i.frequency).replace("_", "-")}</span></td>
      <td>${due ? raw(`<span class="pill ${overdue ? "bad" : soon ? "warn" : "good"}">${esc(due)}${overdue ? " · overdue" : soon ? " · soon" : ""}</span>`) : raw(`<span class="pill">no date set</span>`)}</td>
      <td>${i.doc_file ? raw(`<a href="/files/${esc(String(i.doc_file))}" target="_blank">document</a>`) : raw(`<span class="muted">—</span>`)}</td>
      <td>${i.notes}</td>
      <td class="r"><form method="post" action="/os/compliance/due" style="display:flex;gap:6px;justify-content:flex-end"><input type="hidden" name="id" value="${i.id}"><input type="date" name="next_due" value="${due}" style="width:150px"><button class="btn small secondary">set due</button></form></td>
    </tr>`;
    })
    .join("");
  return h`
  <div class="tablewrap"><table><thead><tr><th>Compliance</th><th>Next due</th><th>Doc</th><th>Notes</th><th class="r">Update</th></tr></thead>
  <tbody>${raw(rows)}</tbody></table></div>
  <div class="card"><h3>Add compliance item</h3>
  <form method="post" action="/os/compliance/add" enctype="multipart/form-data" class="grid">
    <div><label>Name</label><input name="name" required placeholder="Music licence"></div>
    <div><label>Category</label><select name="category"><option>licence</option><option>tax</option><option>safety</option><option>agreement</option><option>other</option></select></div>
    <div><label>Frequency</label><select name="frequency"><option>monthly</option><option>quarterly</option><option>half_yearly</option><option selected>yearly</option><option>one_time</option></select></div>
    <div><label>Next due</label><input type="date" name="next_due"></div>
    <div><label>Document</label><input type="file" name="doc" accept=".pdf,image/*"></div>
    <div class="full"><label>Notes</label><input name="notes"></div>
    <div><button class="btn" type="submit">Add</button></div>
  </form></div>
  <p class="muted">When a renewal is done, set the next due date — the dashboard flags anything due within 15 days.</p>`;
}

// ── Golden Pass operations ─────────────────────────────────────────
async function passAdminPage(msg = ""): Promise<string> {
  const td = today();
  const [subs, deliveries] = await Promise.all([
    all(
      `SELECT s.*, u.name uname, u.email, u.phone, p.name plan_name, p.period, p.price
       FROM subscriptions s JOIN users u ON u.id = s.user_id JOIN pass_plans p ON p.id = s.plan_id
       ORDER BY s.status = 'active' DESC, s.id DESC`,
    ),
    all(
      `SELECT d.*, u.name uname FROM pass_deliveries d
       JOIN subscriptions s ON s.id = d.subscription_id JOIN users u ON u.id = s.user_id WHERE d.delivery_date = ?`,
      td,
    ),
  ]);
  const active = subs.filter((s) => s.status === "active" && String(s.end_date) >= td);
  const delivered = new Map(deliveries.map((d) => [Number(d.subscription_id), d]));

  const todayRows = active
    .map((s) => {
      const d = delivered.get(Number(s.id));
      const prefs = JSON.parse(String(s.preferences || "{}"));
      return h`<tr>
      <td><strong>${s.uname}</strong><br><span class="muted">${prefs.delivery === "delivery" ? "deliver" : "pickup"} · ${s.phone || s.email}</span></td>
      <td>${d ? d.item : raw(`<span class="muted">not planned</span>`)}</td>
      <td>${d ? raw(`<span class="pill ${d.status === "delivered" ? "good" : d.status === "prepared" ? "warn" : ""}">${esc(String(d.status))}</span>`) : ""}</td>
      <td class="r"><form method="post" action="/os/pass/delivery" style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap">
        <input type="hidden" name="subscription_id" value="${s.id}">
        <input name="item" value="${d ? String(d.item) : ""}" placeholder="Watermelon juice + chia" style="width:210px">
        <select name="status" style="width:110px">${raw(["planned", "prepared", "delivered", "skipped"].map((x) => `<option ${d && d.status === x ? "selected" : ""}>${x}</option>`).join(""))}</select>
        <button class="btn small">save</button></form></td>
    </tr>`;
    })
    .join("");

  const subRows = subs
    .map((s) => {
      const prefs = JSON.parse(String(s.preferences || "{}"));
      return h`<tr>
      <td><strong>${s.uname}</strong><br><span class="muted">${s.email}</span></td>
      <td>${s.plan_name}<br><span class="muted">${s.start_date} → ${s.end_date}</span></td>
      <td><span class="pill ${s.status === "active" ? "good" : ""}">${s.status}</span><br>
        <form method="post" action="/os/pass/status" style="display:flex;gap:4px;margin-top:4px"><input type="hidden" name="id" value="${s.id}"><select name="status" style="width:100px">${raw(["active", "paused", "expired", "cancelled"].map((x) => `<option ${s.status === x ? "selected" : ""}>${x}</option>`).join(""))}</select><button class="btn small secondary">set</button></form></td>
      <td style="max-width:230px"><span class="muted">likes:</span> ${prefs.likes || "—"}<br><span class="muted">avoid:</span> ${prefs.dislikes || "—"} ${prefs.allergies ? raw(`<br><span class="pill bad">allergy: ${esc(String(prefs.allergies))}</span>`) : ""}<br><span class="muted">goal:</span> ${prefs.goal || "—"}
      ${s.health_report_file ? raw(`<br><a href="/files/${esc(String(s.health_report_file))}" target="_blank">health report</a>`) : ""}</td>
      <td style="min-width:260px">
        ${s.ai_plan_status === "approved" ? raw(`<span class="pill good">plan live</span>`) : s.ai_plan_status === "draft" ? raw(`<span class="pill warn">draft — review below</span>`) : raw(`<span class="pill">no plan</span>`)}
        ${s.ai_plan ? raw(`<details><summary>view plan</summary><div style="white-space:pre-wrap;font-size:13px;background:var(--gray);border-radius:8px;padding:8px;margin-top:6px">${esc(String(s.ai_plan))}</div></details>`) : ""}
        <form method="post" action="/os/pass/draft" style="margin-top:6px">
          <input type="hidden" name="id" value="${s.id}">
          <input name="health_notes" placeholder="Key points from health report (e.g. low B12, vit D)" style="margin-bottom:6px">
          <button class="btn small" type="submit">AI: draft 7-day plan</button>
          ${s.ai_plan_status === "draft" ? raw(`<button class="btn small" formaction="/os/pass/approve" style="background:var(--good)">Approve & publish</button>`) : ""}
        </form>
      </td>
    </tr>`;
    })
    .join("");

  return h`
  ${msg ? raw(`<div class="flash">${esc(msg)}</div>`) : ""}
  <div class="cards">
    <div class="stat"><div class="label">Active subscribers</div><div class="value">${active.length}</div></div>
    <div class="stat"><div class="label">Today's items planned</div><div class="value">${deliveries.length}</div></div>
    <div class="stat"><div class="label">Delivered today</div><div class="value">${deliveries.filter((d) => d.status === "delivered").length}</div></div>
  </div>
  <h2>Today's production list — ${td}</h2>
  <div class="tablewrap"><table><thead><tr><th>Subscriber</th><th>Item today</th><th>Status</th><th class="r">Plan / update</th></tr></thead>
  <tbody>${raw(todayRows || `<tr><td colspan="4" class="muted">No active subscribers yet.</td></tr>`)}</tbody></table></div>
  <h2>Subscribers</h2>
  <div class="tablewrap"><table><thead><tr><th>Customer</th><th>Plan</th><th>Status</th><th>Preferences</th><th>AI meal plan</th></tr></thead>
  <tbody>${raw(subRows || `<tr><td colspan="5" class="muted">No subscriptions yet — they appear here when customers subscribe on the website.</td></tr>`)}</tbody></table></div>
  <p class="muted">Plan drafts are AI-generated from preferences + report notes and go live only after an admin approves. Plans are food suggestions, not medical advice.</p>`;
}

// ── CCTV ────────────────────────────────────────────────────────────
async function camerasPage(): Promise<string> {
  const [cams, storeOptionsHtml] = await Promise.all([
    all("SELECT c.*, s.name store FROM cameras c JOIN stores s ON s.id = c.store_id WHERE c.active = 1 ORDER BY c.store_id, c.id"),
    storeOptions(),
  ]);
  const grid = cams
    .map((c) => h`<div class="card"><h3>${c.name} <span class="muted">· ${c.store}</span></h3>
      <iframe src="${c.stream_url}" title="${c.name}" style="width:100%;aspect-ratio:16/9;border:0;border-radius:10px;background:#000" allow="autoplay"></iframe>
      <p class="muted">${c.notes}</p></div>`)
    .join("");
  return h`
  ${raw(cams.length ? `<div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(340px,1fr))">${grid}</div>` : "")}
  <div class="card" style="max-width:640px"><h3>Add camera</h3>
  <form method="post" action="/os/cameras/add" class="grid">
    <div><label>Store</label><select name="store_id">${raw(storeOptionsHtml)}</select></div>
    <div><label>Camera name</label><input name="name" required placeholder="Counter cam"></div>
    <div class="full"><label>Stream URL</label><input name="stream_url" required placeholder="http://192.168.1.50:1984/stream.html?src=counter"></div>
    <div class="full"><label>Notes</label><input name="notes" placeholder="IP 192.168.1.64, channel 1"></div>
    <div><button class="btn" type="submit">Add camera</button></div>
  </form></div>
  <div class="card" style="margin-top:14px"><h3>How to connect your DVR/cameras</h3>
  <p>Browsers can't play camera RTSP streams directly, so a tiny relay converts them:</p>
  <ol>
    <li>On any small computer on the store network (or the DVR PC), run <strong>go2rtc</strong> (a single free executable).</li>
    <li>In its config, add each camera's RTSP URL — for most Indian DVRs (Hikvision/CP Plus): <code>rtsp://user:pass@CAMERA_IP:554/Streaming/Channels/101</code>.</li>
    <li>go2rtc gives each camera a browser-playable page like <code>http://RELAY_IP:1984/stream.html?src=cam1</code> — paste that as the Stream URL above.</li>
    <li>To watch from outside the store network, expose the relay via Tailscale (simplest, free) or your router's port forwarding.</li>
  </ol>
  <p class="muted">Tell me your camera/DVR model and I'll write the exact config file for it.</p></div>`;
}

export const osPeopleRoutes: Route[] = [
  // Staff (admin only — salaries & KYC live here)
  ["GET", /^\/os\/staff$/, async (req, res, _p, url) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    send(res, 200, osLayout("Staff management", await staffPage(url.searchParams.get("msg") ?? ""), user, "/os/staff"));
  }],
  ["POST", /^\/os\/staff\/add$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const { fields: f, files } = await readMultipart(req);
    let kycFile = "";
    const kyc = files.find((x) => x.field === "kyc" && x.data.length > 0);
    if (kyc) {
      kycFile = `kyc-${Date.now()}${path.extname(kyc.filename).slice(0, 8) || ".bin"}`;
      await saveUpload(kycFile, kyc.data, kyc.contentType);
    }
    await run(
      `INSERT INTO staff_profiles (name, phone, role_title, monthly_salary, joining_date, weekly_off, shift_start, shift_end, kyc_notes, kyc_file, store_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      (f.get("name") ?? "").trim(), (f.get("phone") ?? "").trim(), (f.get("role_title") ?? "").trim(),
      Number(f.get("monthly_salary")) || 0, f.get("joining_date") || today(), f.get("weekly_off") || "Sunday",
      f.get("shift_start") || "09:00", f.get("shift_end") || "21:00", (f.get("kyc_notes") ?? "").trim(), kycFile,
      Number(f.get("store_id")) || 1,
    );
    await audit(user.id, "staff.add", "staff_profiles", f.get("name") ?? "");
    redirect(res, "/os/staff?msg=" + encodeURIComponent("Staff member added."));
  }],
  ["POST", /^\/os\/staff\/attendance$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    await run(
      `INSERT INTO attendance (staff_id, att_date, status) VALUES (?, ?, ?)
       ON CONFLICT(staff_id, att_date) DO UPDATE SET status = excluded.status`,
      Number(f.get("staff_id")), today(), f.get("status") || "present",
    );
    await audit(user.id, "staff.attendance", "attendance", `staff#${f.get("staff_id")} → ${f.get("status")}`);
    redirect(res, "/os/staff");
  }],
  ["POST", /^\/os\/staff\/pay$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    const amount = Number(f.get("amount")) || 0;
    if (amount > 0) {
      await run("INSERT INTO salary_payments (staff_id, pay_month, amount, paid_on, notes, user_id) VALUES (?, ?, ?, ?, ?, ?)",
        Number(f.get("staff_id")), f.get("pay_month") || thisMonth(), amount, f.get("paid_on") || today(), (f.get("notes") ?? "").trim(), user.id);
      await audit(user.id, "staff.salary.pay", "salary_payments", `staff#${f.get("staff_id")} ${money(amount)} (${f.get("pay_month")})`);
    }
    redirect(res, "/os/staff?msg=" + encodeURIComponent("Payment recorded."));
  }],

  // Compliance (admin only)
  ["GET", /^\/os\/compliance$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    send(res, 200, osLayout("Legal & compliance", await compliancePage(), user, "/os/compliance"));
  }],
  ["POST", /^\/os\/compliance\/add$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const { fields: f, files } = await readMultipart(req);
    let docFile = "";
    const doc = files.find((x) => x.field === "doc" && x.data.length > 0);
    if (doc) {
      docFile = `compliance-${Date.now()}${path.extname(doc.filename).slice(0, 8) || ".pdf"}`;
      await saveUpload(docFile, doc.data, doc.contentType);
    }
    await run("INSERT INTO compliance_items (name, category, frequency, next_due, doc_file, notes) VALUES (?, ?, ?, ?, ?, ?)",
      (f.get("name") ?? "").trim(), f.get("category") || "other", f.get("frequency") || "yearly",
      f.get("next_due") || null, docFile, (f.get("notes") ?? "").trim());
    await audit(user.id, "compliance.add", "compliance_items", f.get("name") ?? "");
    redirect(res, "/os/compliance");
  }],
  ["POST", /^\/os\/compliance\/due$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    await run("UPDATE compliance_items SET next_due = ? WHERE id = ?", f.get("next_due") || null, Number(f.get("id")));
    await audit(user.id, "compliance.due.set", "compliance_items", `#${f.get("id")} → ${f.get("next_due")}`);
    redirect(res, "/os/compliance");
  }],

  // Golden Pass ops (staff can view/update deliveries; plan approval is admin)
  ["GET", /^\/os\/pass$/, async (req, res, _p, url) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("Golden Pass", await passAdminPage(url.searchParams.get("msg") ?? ""), user, "/os/pass"));
  }],
  ["POST", /^\/os\/pass\/delivery$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    const f = await readForm(req);
    const subId = Number(f.get("subscription_id"));
    const item = (f.get("item") ?? "").trim() || "Chef's choice";
    await run(
      `INSERT INTO pass_deliveries (subscription_id, delivery_date, item, status) VALUES (?, ?, ?, ?)
       ON CONFLICT(subscription_id, delivery_date) DO UPDATE SET item = excluded.item, status = excluded.status`,
      subId, today(), item, f.get("status") || "planned",
    );
    await audit(user.id, "pass.delivery", "pass_deliveries", `sub#${subId}: ${item} (${f.get("status")})`);
    redirect(res, "/os/pass");
  }],
  ["POST", /^\/os\/pass\/status$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    await run("UPDATE subscriptions SET status = ? WHERE id = ?", f.get("status") || "active", Number(f.get("id")));
    await audit(user.id, "pass.status", "subscriptions", `#${f.get("id")} → ${f.get("status")}`);
    redirect(res, "/os/pass");
  }],
  ["POST", /^\/os\/pass\/draft$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    const sub = await get("SELECT * FROM subscriptions WHERE id = ?", Number(f.get("id")));
    if (!sub) return redirect(res, "/os/pass");
    if (!aiEnabled()) return redirect(res, "/os/pass?msg=" + encodeURIComponent("Plan drafting needs ANTHROPIC_API_KEY set in the server environment."));
    const menuRows = await all("SELECT c.name cat, m.name, m.price_regular FROM menu_items m JOIN menu_categories c ON c.id = m.category_id WHERE m.active = 1");
    const menu = menuRows.map((r) => `${r.cat}: ${r.name} (₹${r.price_regular})`).join("\n");
    try {
      const plan = await draftMealPlan(String(sub.preferences || "{}"), (f.get("health_notes") ?? "").trim(), menu);
      await run("UPDATE subscriptions SET ai_plan = ?, ai_plan_status = 'draft' WHERE id = ?", plan, Number(sub.id));
      await audit(user.id, "ai.pass.draft_plan", "subscriptions", `#${sub.id}`);
      redirect(res, "/os/pass?msg=" + encodeURIComponent("Draft plan ready — review it under the subscriber and approve to publish."));
    } catch (e) {
      redirect(res, "/os/pass?msg=" + encodeURIComponent("AI draft failed: " + String(e instanceof Error ? e.message : e).slice(0, 120)));
    }
  }],
  ["POST", /^\/os\/pass\/approve$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    await run("UPDATE subscriptions SET ai_plan_status = 'approved' WHERE id = ? AND ai_plan != ''", Number(f.get("id")));
    await audit(user.id, "pass.plan.approve", "subscriptions", `#${f.get("id")}`);
    redirect(res, "/os/pass?msg=" + encodeURIComponent("Plan approved — the customer can now see it in their account."));
  }],

  // CCTV
  ["GET", /^\/os\/cameras$/, async (req, res) => {
    const user = await requireOs(req, res);
    if (!user) return;
    send(res, 200, osLayout("CCTV", await camerasPage(), user, "/os/cameras"));
  }],
  ["POST", /^\/os\/cameras\/add$/, async (req, res) => {
    const user = await requireOs(req, res, true);
    if (!user) return;
    const f = await readForm(req);
    await run("INSERT INTO cameras (store_id, name, stream_url, notes) VALUES (?, ?, ?, ?)",
      Number(f.get("store_id")) || 1, (f.get("name") ?? "").trim(), (f.get("stream_url") ?? "").trim(), (f.get("notes") ?? "").trim());
    await audit(user.id, "camera.add", "cameras", f.get("name") ?? "");
    redirect(res, "/os/cameras");
  }],
];
