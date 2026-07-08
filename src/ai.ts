/**
 * AI layer — Claude API over built-in fetch. Every feature degrades gracefully
 * when ANTHROPIC_API_KEY is not configured, so the OS works without AI too.
 */
import { all } from "./db.js";

const API_URL = "https://api.anthropic.com/v1/messages";
const MODEL = process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5";

export function aiEnabled(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

interface ContentBlock {
  type: string;
  text?: string;
  [k: string]: unknown;
}

async function callClaude(body: Record<string, unknown>): Promise<{ content: ContentBlock[]; stop_reason: string }> {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY ?? "",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 2000, ...body }),
  });
  if (!res.ok) throw new Error(`Claude API error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as { content: ContentBlock[]; stop_reason: string };
}

function textOf(content: ContentBlock[]): string {
  return content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
}

// ── Invoice photo → structured expense entry ───────────────────────
export interface InvoiceExtract {
  spend_date: string;
  vendor: string;
  description: string;
  amount: number;
  suggested_head: string;
}

export async function extractInvoice(imageBase64: string, mediaType: string, heads: string[]): Promise<InvoiceExtract> {
  const resp = await callClaude({
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: imageBase64 } },
          {
            type: "text",
            text:
              `This is a photo of a bill/receipt/invoice from an Indian vendor for a fruit juice shop. ` +
              `Extract and return ONLY a JSON object with keys: spend_date (YYYY-MM-DD; today if unreadable), ` +
              `vendor (string), description (short summary of items), amount (final total as number, INR), ` +
              `suggested_head (exactly one of: ${heads.join(", ")}). No other text.`,
          },
        ],
      },
    ],
  });
  const text = textOf(resp.content);
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  const parsed = JSON.parse(json) as InvoiceExtract;
  parsed.amount = Number(parsed.amount) || 0;
  return parsed;
}

// ── Natural-language budget query ──────────────────────────────────
export async function budgetAnswer(question: string, context: string): Promise<string> {
  const resp = await callClaude({
    max_tokens: 700,
    messages: [
      {
        role: "user",
        content:
          `You are the accounts assistant of Bocco, a fruit juice & fruit bowl store in India. ` +
          `Current month budget status (JSON):\n${context}\n\n` +
          `Question from the admin: "${question}"\n\n` +
          `Answer briefly in plain language with amounts in ₹. If the question is about a proposed spend, say clearly whether ` +
          `it fits the remaining budget of the relevant head, how much would remain after it, and flag any breach.`,
      },
    ],
  });
  return textOf(resp.content);
}

// ── OS-wide natural-language search (read-only SQL tool loop) ─────
const SCHEMA_HINT = `
Tables (Postgres): stores(id,name), users(id,name,email,role,store_id),
menu_categories(id,name), menu_items(id,category_id,name,price_regular,price_large,active),
recipes(id,menu_item_id,steps,prep_minutes), recipe_ingredients(recipe_id,name,qty,unit),
sops(id,title,category,content), checklists(id,name,kind,items), checklist_runs(checklist_id,store_id,user_id,run_date,done_items),
inventory_items(id,name,unit,yield_pct,par_level), purchases(id,store_id,item_id,vendor,qty,rate,total,buy_date),
stock_entries(store_id,item_id,entry_date,opening,purchased,used,wasted,closing),
wastage_log(store_id,item_id,qty,reason,waste_date), daily_prices(item_id,price_date,price),
orders(id,store_id,ext_id,ordered_at,items_text,addons_text,amount,payment_mode),
budget_heads(id,name,monthly_limit,is_fixed), expenses(id,store_id,head_id,spend_date,vendor,description,amount),
staff_profiles(id,name,role_title,monthly_salary,weekly_off,shift_start,shift_end,store_id),
attendance(staff_id,att_date,status,in_time,out_time), salary_payments(staff_id,pay_month,amount,paid_on),
compliance_items(id,name,category,frequency,next_due), pass_plans(id,name,period,price),
subscriptions(id,user_id,plan_id,start_date,end_date,status,preferences),
pass_deliveries(subscription_id,delivery_date,item,status).
Dates are TEXT 'YYYY-MM-DD' (ordered_at is 'YYYY-MM-DD HH:MM'). Amounts are INR.`;

const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|attach|pragma|replace|vacuum)\b/i;

export async function safeSelect(sql: string): Promise<{ rows?: unknown[]; error?: string }> {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (!/^select|^with/i.test(trimmed) || FORBIDDEN.test(trimmed)) {
    return { error: "Only read-only SELECT queries are allowed." };
  }
  try {
    const rows = (await all(trimmed)).slice(0, 200);
    return { rows };
  } catch (e) {
    return { error: String(e) };
  }
}

export async function aiSearch(question: string): Promise<string> {
  const tools = [
    {
      name: "query",
      description: "Run a read-only SQLite SELECT query against the Bocco OS database and get rows back as JSON.",
      input_schema: {
        type: "object",
        properties: { sql: { type: "string", description: "A single SELECT statement." } },
        required: ["sql"],
      },
    },
  ];
  const messages: Array<Record<string, unknown>> = [
    {
      role: "user",
      content:
        `You are the AI search of Bocco OS (fruit juice & bowls store, India). Answer the user's question by querying the database.\n` +
        SCHEMA_HINT +
        `\nToday is ${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })}.` +
        `\nQuestion: "${question}"\n` +
        `Use the query tool as needed (max 5 queries), then answer concisely in plain language with ₹ amounts and dates. ` +
        `If nothing matches, say so.`,
    },
  ];

  for (let turn = 0; turn < 6; turn++) {
    const resp = await callClaude({ messages, tools, max_tokens: 1500 });
    if (resp.stop_reason !== "tool_use") return textOf(resp.content);
    messages.push({ role: "assistant", content: resp.content });
    const results = await Promise.all(
      resp.content
        .filter((b) => b.type === "tool_use")
        .map(async (b) => {
          const sql = String((b.input as { sql?: string })?.sql ?? "");
          const out = await safeSelect(sql);
          return {
            type: "tool_result",
            tool_use_id: b.id,
            content: JSON.stringify(out.error ? { error: out.error } : out.rows).slice(0, 12000),
          };
        }),
    );
    messages.push({ role: "user", content: results });
  }
  return "I couldn't finish answering that — try a more specific question.";
}

// ── Golden Pass meal plan draft ─────────────────────────────────────
export async function draftMealPlan(prefs: string, healthNotes: string, menu: string): Promise<string> {
  const resp = await callClaude({
    max_tokens: 1800,
    messages: [
      {
        role: "user",
        content:
          `You are Bocco's nutrition planner. A Golden Pass subscriber gets ONE item per day (juice, smoothie or fruit bowl, with add-ons).\n` +
          `Available menu:\n${menu}\n\nSubscriber preferences (JSON): ${prefs}\n` +
          `Notes from their health checkup (may be empty): ${healthNotes}\n\n` +
          `Draft a 7-day plan. For each day give: item, size, add-ons, and one line on why (which vitamin/mineral it targets). ` +
          `Respect allergies and dislikes strictly. Plain text, Day 1..Day 7. ` +
          `End with a one-line disclaimer that this is a food plan, not medical advice.`,
      },
    ],
  });
  return textOf(resp.content);
}

// ── Reorder suggestion for the closing purchase list ───────────────
export async function reorderAdvice(context: string): Promise<string> {
  const resp = await callClaude({
    max_tokens: 900,
    messages: [
      {
        role: "user",
        content:
          `You plan tomorrow's fruit purchase for Bocco (juice & fruit bowl store, India). Data (JSON):\n${context}\n\n` +
          `Suggest what to buy tomorrow morning and roughly how much, considering current stock vs par level, ` +
          `recent daily usage, yield %, and spoilage. Short bullet list, one line per item, with reasoning kept brief.`,
      },
    ],
  });
  return textOf(resp.content);
}
