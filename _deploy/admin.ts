// Auxilium admin panel API — Supabase edge function `admin` (separate from the student `api` function).
// POST JSON {action, pin, ...}. WhatsApp webhook: GET/POST ?wa=1. See /home/claude/admin/SPEC.md.
import { createClient } from "npm:@supabase/supabase-js@2";

/* ============================== basics ============================== */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const env = (k: string) => Deno.env.get(k) || "";
const SRK = () => env("SUPABASE_SERVICE_ROLE_KEY") || env("SUPABASE_SECRET_KEY") ||
  (() => { try { const j = JSON.parse(env("SUPABASE_SECRET_KEYS") || "{}"); return (Object.values(j)[0] as string) || ""; } catch { return ""; } })();
const GRAPH = "https://graph.facebook.com/v21.0";
const YT = "https://www.googleapis.com/youtube/v3";
const SCHOOL_NAME = "Auxilium School of Interior Design";
const AI_COST: Record<string, number> = { lesson: 5, quiz: 3, video_script: 5, post: 1 };
const START_CREDITS = 200;

// deno-lint-ignore no-explicit-any
type Any = any;
let _sb: Any = null;
function db(): Any {
  if (!_sb) {
    const url = env("SUPABASE_URL"), key = SRK();
    if (!url || !key) throw new AppErr("server_error", 500, "Database is not configured on the server");
    _sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _sb;
}

class AppErr extends Error {
  constructor(public code: string, public status = 400, public detail?: string, public extra: Record<string, unknown> = {}) {
    super(code + (detail ? ": " + detail : ""));
  }
}
const bad = (detail: string) => new AppErr("bad_input", 400, detail);
const notConnected = (what: string) => new AppErr("not_connected", 400, `${what} is not connected yet. Add it in Settings > Integrations.`);

const out = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const s = (v: unknown, n = 2000) => String(v ?? "").slice(0, n);

/* ============================== validation ============================== */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVICE_RE = /^[A-Za-z0-9_-]{4,80}$/;

function str(v: unknown, field: string, o: { max?: number; required?: boolean } = {}): string {
  const max = o.max ?? 200;
  if (v === undefined || v === null || v === "") {
    if (o.required) throw bad(`${field} is required`);
    return "";
  }
  if (typeof v !== "string" && typeof v !== "number") throw bad(`${field} must be text`);
  const t = String(v).trim();
  if (o.required && !t) throw bad(`${field} is required`);
  if (t.length > max) throw bad(`${field} is too long (max ${max} characters)`);
  return t;
}
function uuid(v: unknown, field = "id"): string {
  const t = typeof v === "string" ? v.trim() : "";
  if (!UUID_RE.test(t)) throw bad(`${field} must be a valid id`);
  return t.toLowerCase();
}
function optUuid(v: unknown, field: string): string | null {
  return v === undefined || v === null || v === "" ? null : uuid(v, field);
}
function num(v: unknown, field: string, o: { min?: number; max?: number; required?: boolean; int?: boolean } = {}): number | null {
  if (v === undefined || v === null || v === "") {
    if (o.required) throw bad(`${field} is required`);
    return null;
  }
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw bad(`${field} must be a number`);
  if (o.int && !Number.isInteger(n)) throw bad(`${field} must be a whole number`);
  if (o.min !== undefined && n < o.min) throw bad(`${field} must be at least ${o.min}`);
  if (o.max !== undefined && n > o.max) throw bad(`${field} must be at most ${o.max}`);
  return n;
}
function oneOf<T extends string>(v: unknown, field: string, list: readonly T[], def?: T): T {
  if ((v === undefined || v === null || v === "") && def !== undefined) return def;
  if (typeof v !== "string" || !list.includes(v as T)) throw bad(`${field} must be one of: ${list.join(", ")}`);
  return v as T;
}
function dateStr(v: unknown, field: string, required = false): string {
  if (v === undefined || v === null || v === "") { if (required) throw bad(`${field} is required`); return ""; }
  const t = String(v).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) throw bad(`${field} must be a date like 2026-12-26`);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) throw bad(`${field} is not a real date`);
  if (+m[1] < 2000 || +m[1] > 2100) throw bad(`${field} year is out of range`);
  return t;
}
function phone(v: unknown, field = "phone", required = false): string {
  const t = str(v, field, { max: 20, required });
  if (t && !/^\+?[0-9 ()-]{6,20}$/.test(t)) throw bad(`${field} must be a phone number`);
  if (t && t.replace(/\D/g, "").length < 6) throw bad(`${field} must be a phone number`);
  return t;
}
function device(v: unknown, required = true): string {
  if (!required && (v === undefined || v === null || v === "")) return "";
  const t = typeof v === "string" ? v.trim() : "";
  if (!DEVICE_RE.test(t)) throw bad("device is missing or invalid");
  return t;
}
const phoneKey = (p: unknown) => String(p ?? "").replace(/\D/g, "").slice(-10);
// characters that would break a PostgREST or() filter
const safeQ = (q: unknown) => str(q, "q", { max: 80 }).replace(/[,()*%\\"':]/g, " ").replace(/\s+/g, " ").trim();

/* ============================== money / dates ============================== */
const toPaise = (rupees: number) => Math.round(rupees * 100 + (rupees >= 0 ? 1e-7 : -1e-7));
const fromPaise = (p: number) => p / 100;
const round2 = (n: number) => fromPaise(toPaise(n));
const IST_MS = 330 * 60000;
function istParts(d: Date) {
  const x = new Date(d.getTime() + IST_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
}
const pad2 = (n: number) => String(n).padStart(2, "0");
const istDay = (d: Date) => { const p = istParts(d); return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`; };
const istStart = (ymd: string) => new Date(`${ymd}T00:00:00+05:30`);
function monthRange(month: string): [string, string] {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m || +m[2] < 1 || +m[2] > 12 || +m[1] < 2000 || +m[1] > 2100) throw bad("month must look like 2026-12");
  const y = +m[1], mo = +m[2];
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${pad2(mo + 1)}`;
  return [istStart(`${y}-${pad2(mo)}-01`).toISOString(), istStart(`${next}-01`).toISOString()];
}
/** Indian financial year (April–March, IST) e.g. "26-27" */
function fyOf(d: Date): string {
  const { y, m } = istParts(d);
  const start = m >= 4 ? y : y - 1;
  return `${pad2(start % 100)}-${pad2((start + 1) % 100)}`;
}
const FY_TOKEN = /(20)?(\d{2})-(\d{2})/;
function hasFyToken(prefix: string) {
  if (prefix.includes("{FY}")) return true;
  const m = FY_TOKEN.exec(prefix);
  return !!m && (+m[2] + 1) % 100 === +m[3];
}
/** Put the payment's financial year into the invoice prefix ("AUX/26-27/" -> "AUX/27-28/" next year). */
function prefixFor(prefix: string, fy: string): string {
  if (prefix.includes("{FY}")) return prefix.replace("{FY}", fy);
  const m = FY_TOKEN.exec(prefix);
  if (m && (+m[2] + 1) % 100 === +m[3]) return prefix.replace(FY_TOKEN, m[1] ? `20${fy}` : fy);
  return `${prefix}${fy}/`; // no year in the prefix: add one so numbers never repeat across years
}

/* ============================== GST ============================== */
const STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
  "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
  "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman and Nicobar Islands",
  "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
};
const norm = (x: string) => x.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
const STATE_BY_NAME: Record<string, string> = Object.fromEntries(Object.entries(STATES).map(([c, n]) => [norm(n), c]));
Object.assign(STATE_BY_NAME, { tn: "33", orissa: "21", pondicherry: "34", newdelhi: "07", jandk: "01", jammukashmir: "01",
  uttaranchal: "05", ap: "37", ka: "29", mh: "27", kl: "32", ts: "36", tg: "36", up: "09", wb: "19" });
function stateCode(x: unknown): string {
  const t = String(x ?? "").trim();
  if (!t) return "";
  if (/^\d{1,2}$/.test(t)) return pad2(+t);
  const m = /^(\d{2})\s*-/.exec(t); // "33-Tamil Nadu"
  if (m) return m[1];
  return STATE_BY_NAME[norm(t)] || "";
}
function bizStateCode(biz: Any): string {
  return stateCode(biz.state_code) || stateCode(biz.state) || (/^\d{2}/.test(biz.gstin || "") ? String(biz.gstin).slice(0, 2) : "");
}
function placeOfSupply(code: string) { return code && STATES[code] ? `${code}-${STATES[code]}` : ""; }
function gstRate(biz: Any): number {
  if (biz.gst_registered === false) return 0;
  const r = Number(biz.gst_rate);
  return [0, 5, 12, 18, 28].includes(r) && biz.gst_rate !== "" && biz.gst_rate !== null && biz.gst_rate !== undefined ? r : 18;
}
/** amounts are GST-inclusive. Integer paise maths so the parts always add up to the total. */
function splitGst(amount: number, rate: number) {
  const a = toPaise(amount);
  const taxable = rate > 0 ? Math.round((a * 100) / (100 + rate)) : a;
  return { amount: fromPaise(a), taxable: fromPaise(taxable), gst: fromPaise(a - taxable) };
}
function taxOf(p: Any, biz: Any) {
  const rate = Number(p.gst_rate) || 0;
  const amountP = toPaise(Number(p.amount) || 0);
  const taxableP = p.taxable === null || p.taxable === undefined ? toPaise(splitGst(fromPaise(amountP), rate).taxable) : toPaise(Number(p.taxable));
  const gstP = amountP - taxableP;
  const bcode = bizStateCode(biz), scode = stateCode(p.student_state);
  const inter = !!(bcode && scode && bcode !== scode);
  const cgstP = inter ? 0 : Math.round(gstP / 2);
  return {
    rate, type: inter ? "inter" : "intra",
    taxable: fromPaise(taxableP), gst: fromPaise(gstP),
    cgst: fromPaise(cgstP), sgst: fromPaise(inter ? 0 : gstP - cgstP), igst: fromPaise(inter ? gstP : 0),
    total: fromPaise(amountP), place_of_supply: placeOfSupply(scode || bcode),
    cgst_rate: inter ? 0 : rate / 2, sgst_rate: inter ? 0 : rate / 2, igst_rate: inter ? rate : 0,
  };
}
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
  "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function words99(n: number) { return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : ""); }
function words(n: number): string {
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const th = Math.floor(n / 1000); n %= 1000;
  const h = Math.floor(n / 100); n %= 100;
  if (crore) parts.push(words(crore) + " Crore");
  if (lakh) parts.push(words99(lakh) + " Lakh");
  if (th) parts.push(words99(th) + " Thousand");
  if (h) parts.push(ONES[h] + " Hundred");
  if (n) parts.push(words99(n));
  return parts.join(" ");
}
function amountInWords(amount: number) {
  const p = toPaise(amount), r = Math.floor(p / 100), ps = p % 100;
  return `Rupees ${words(r)}${ps ? " and " + words99(ps) + " Paise" : ""} Only`;
}
function csvCell(v: unknown) {
  let t = v === null || v === undefined ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(t)) t = "'" + t; // stop spreadsheet formula injection
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}
const csvRow = (cells: unknown[]) => cells.map(csvCell).join(",");

/* ============================== db helpers ============================== */
async function run(p: PromiseLike<Any>): Promise<Any> {
  const r = await p;
  if (r?.error) throw new AppErr("server_error", 500, "Database: " + (r.error.message || String(r.error)), { db_code: r.error.code });
  return r;
}
async function fetchAll(build: () => Any, cap = 10000): Promise<Any[]> {
  const rows: Any[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const { data } = await run(build().range(from, from + 999));
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}
async function audit(action: string, detail: Record<string, unknown>) {
  try {
    const { error } = await db().from("audit_log").insert({ action, detail });
    if (error) console.error("audit", action, error.message);
  } catch (e) { console.error("audit", action, (e as Error).message); }
}
const sumBy = (rows: Any[], k: string) => fromPaise(rows.reduce((t, r) => t + toPaise(Number(r[k]) || 0), 0));

/* ============================== settings ============================== */
type FieldDef = { secret?: boolean; type?: "bool" | "num"; max?: number; norm?: (v: string) => string };
const digits = (field: string, min = 5, max = 25) => (v: string) => {
  const t = v.replace(/\s/g, "");
  if (t && !new RegExp(`^\\d{${min},${max}}$`).test(t)) throw bad(`${field} must be ${min === max ? min : min + "-" + max} digits`);
  return t;
};
const FIELDS: Record<string, Record<string, FieldDef>> = {
  business: {
    name: { max: 120 }, address: { max: 400 }, state: { max: 60 }, phone: { max: 20 }, email: { max: 120 },
    website: { max: 120 }, pan: { max: 10, norm: (v) => v.toUpperCase().replace(/\s/g, "") },
    gstin: {
      max: 20, norm: (v) => {
        const t = v.toUpperCase().replace(/\s/g, "");
        if (t && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(t)) throw bad("GSTIN must be 15 characters like 33ABCDE1234F1Z5");
        return t;
      },
    },
    state_code: { max: 2, norm: (v) => { const t = v.trim(); if (t && !/^\d{1,2}$/.test(t)) throw bad("state_code must be 2 digits"); return t ? pad2(+t) : ""; } },
    hsn_sac: { max: 8, norm: (v) => { if (v && !/^\d{4,8}$/.test(v)) throw bad("HSN/SAC must be 4-8 digits"); return v; } },
    invoice_prefix: {
      max: 24, norm: (v) => {
        if (!v) return v;
        if (!/^[A-Za-z0-9/_{}-]+$/.test(v)) throw bad("invoice_prefix can use letters, digits, / - _ only");
        if (!hasFyToken(v)) throw bad("invoice_prefix must contain the financial year, e.g. AUX/26-27/ or AUX/{FY}/");
        return v;
      },
    },
    gst_registered: { type: "bool" }, gst_rate: { type: "num" },
  },
  meta: {
    token: { secret: true, max: 1000 }, ad_account_id: { max: 40, norm: (v) => digits("ad_account_id")(v.replace(/^act_/i, "")) },
    page_id: { max: 40, norm: digits("page_id") }, ig_user_id: { max: 40, norm: digits("ig_user_id") },
  },
  youtube: {
    api_key: { secret: true, max: 200 },
    channel_id: { max: 100, norm: (v) => { if (v && !/^(UC[\w-]{20,24}|@[\w.\-]{3,100})$/.test(v)) throw bad("channel_id must look like UCxxxxxxxx or @handle"); return v; } },
  },
  google_ads: {
    developer_token: { secret: true, max: 200 }, oauth_refresh_token: { secret: true, max: 1000 }, client_secret: { secret: true, max: 200 },
    client_id: { max: 200 }, customer_id: { max: 20, norm: (v) => digits("customer_id", 10, 10)(v.replace(/-/g, "")) },
    login_customer_id: { max: 20, norm: (v) => digits("login_customer_id", 10, 10)(v.replace(/-/g, "")) },
    api_version: { max: 5, norm: (v) => { if (v && !/^v\d{2}$/.test(v)) throw bad("api_version must look like v26"); return v; } },
  },
  whatsapp: {
    token: { secret: true, max: 1000 }, verify_token: { secret: true, max: 200 }, app_secret: { secret: true, max: 200 },
    phone_number_id: { max: 40, norm: digits("phone_number_id") }, waba_id: { max: 40, norm: digits("waba_id") },
  },
};
const BUSINESS_DEFAULT = {
  name: SCHOOL_NAME, gstin: "", address: "", state: "", state_code: "", hsn_sac: "999293", invoice_prefix: "AUX/26-27/",
  gst_registered: true, phone: "", email: "", website: "", pan: "",
};

async function loadSettings(): Promise<Record<string, Any>> {
  const { data } = await run(db().from("settings").select("key,value"));
  const m: Record<string, Any> = {};
  for (const r of data || []) m[r.key] = r.value && typeof r.value === "object" ? r.value : {};
  m.business = { ...BUSINESS_DEFAULT, ...(m.business || {}) };
  for (const k of ["meta", "youtube", "google_ads", "whatsapp", "ai"]) m[k] = m[k] || {};
  return m;
}
const mask = (v: unknown) => { const t = String(v || ""); return !t ? "" : t.length < 10 ? "••••" : "••••" + t.slice(-4); };
const webhookUrl = () => (env("SUPABASE_URL") ? `${env("SUPABASE_URL").replace(/\/$/, "")}/functions/v1/admin?wa=1` : "");
function integrationStatus(st: Record<string, Any>) {
  const m = st.meta, y = st.youtube, g = st.google_ads, w = st.whatsapp;
  return {
    meta: {
      connected: !!m.token, ads_ready: !!(m.token && m.ad_account_id), pages_ready: !!(m.token && (m.page_id || m.ig_user_id)),
      token_hint: mask(m.token), ad_account_id: m.ad_account_id || "", page_id: m.page_id || "", ig_user_id: m.ig_user_id || "",
    },
    youtube: { connected: !!(y.api_key && y.channel_id), api_key_hint: mask(y.api_key), channel_id: y.channel_id || "" },
    google_ads: {
      connected: gadsReady(g), developer_token_hint: mask(g.developer_token), oauth_refresh_token_hint: mask(g.oauth_refresh_token),
      client_secret_hint: mask(g.client_secret), client_id: g.client_id || "", customer_id: g.customer_id || "",
      login_customer_id: g.login_customer_id || "", api_version: g.api_version || gadsVersion(g),
    },
    whatsapp: {
      connected: !!(w.token && w.phone_number_id), token_hint: mask(w.token), phone_number_id: w.phone_number_id || "",
      waba_id: w.waba_id || "", verify_token_set: !!w.verify_token, verify_token_hint: mask(w.verify_token),
      app_secret_set: !!w.app_secret, webhook_url: webhookUrl(),
    },
  };
}
async function settingsView(st?: Record<string, Any>) {
  st = st || await loadSettings();
  const biz = st.business;
  return {
    business: { ...biz, gst_rate: gstRate(biz), place_of_supply: placeOfSupply(bizStateCode(biz)) },
    integrations: integrationStatus(st), credits: await creditBalance(), webhook_url: webhookUrl(),
  };
}

/* ============================== providers ============================== */
function providerMsg(j: Any, status: number): string {
  const e = Array.isArray(j) ? j.find((x) => x?.error)?.error : j?.error;
  if (e && typeof e === "object") {
    const gd = e.details?.[0]?.errors?.[0]?.message;
    return s(e.error_user_msg || gd || e.message || JSON.stringify(e), 400);
  }
  if (typeof e === "string") return s(j.error_description ? `${e}: ${j.error_description}` : e, 400);
  return `HTTP ${status}` + (j?.raw ? ` ${s(j.raw, 200)}` : "");
}
async function http(url: string, init: RequestInit & { timeout?: number }, provider: string): Promise<Any> {
  let r: Response;
  try {
    r = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeout || 20000) });
  } catch (e) {
    const n = (e as Error)?.name;
    throw new AppErr("provider_error", 502, `${provider} did not respond (${n === "TimeoutError" || n === "AbortError" ? "timed out" : (e as Error).message})`);
  }
  const txt = await r.text();
  let j: Any;
  try { j = txt ? JSON.parse(txt) : {}; } catch { j = { raw: txt }; }
  const errObj = Array.isArray(j) ? j.find((x) => x?.error)?.error : j?.error;
  if (!r.ok || errObj) {
    throw new AppErr("provider_error", 502, `${provider}: ${providerMsg(j, r.status)}`, {
      provider_code: typeof errObj === "object" ? errObj?.code ?? null : errObj ?? null, http_status: r.status,
    });
  }
  return j;
}
async function graph(token: string, path: string, params: Record<string, string> = {}, opts: { method?: string; form?: Record<string, string>; json?: unknown; timeout?: number } = {}) {
  const u = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  let body: BodyInit | undefined;
  if (opts.form) body = new URLSearchParams(opts.form);
  if (opts.json !== undefined) { body = JSON.stringify(opts.json); headers["Content-Type"] = "application/json"; }
  return http(u.toString(), { method: opts.method || (body ? "POST" : "GET"), headers, body, timeout: opts.timeout }, "Meta");
}

/* ---------- Meta ads ---------- */
const META_PRESET: Record<string, string> = { today: "today", "7d": "last_7d", "30d": "last_30d" };
const range = (v: unknown) => oneOf(v, "range", ["today", "7d", "30d"] as const, "7d");
const LEAD_TYPES = ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "onsite_web_lead"];
const MSG_TYPES = ["onsite_conversion.messaging_conversation_started_7d"];
function actionVal(actions: Any, types: string[]) {
  if (!Array.isArray(actions)) return 0;
  for (const t of types) { const a = actions.find((x: Any) => x?.action_type === t); if (a) return Number(a.value) || 0; }
  return 0;
}
function mapInsights(row: Any) {
  const r = row || {};
  const spend = round2(Number(r.spend) || 0), clicks = Number(r.clicks) || 0, impressions = Number(r.impressions) || 0;
  const leads = actionVal(r.actions, LEAD_TYPES);
  return {
    spend, impressions, reach: Number(r.reach) || 0, clicks,
    ctr: r.ctr !== undefined ? round2(Number(r.ctr) || 0) : impressions ? round2((clicks / impressions) * 100) : 0,
    cpc: r.cpc !== undefined ? round2(Number(r.cpc) || 0) : clicks ? round2(spend / clicks) : 0,
    leads, messages: actionVal(r.actions, MSG_TYPES), cost_per_lead: leads ? round2(spend / leads) : null,
  };
}
const INSIGHT_FIELDS = "spend,impressions,reach,clicks,ctr,cpc,actions";
function metaAds(st: Record<string, Any>) {
  const m = st.meta;
  if (!m.token || !m.ad_account_id) throw notConnected("Meta Ads");
  return { token: m.token as string, act: `act_${m.ad_account_id}` };
}
async function metaOverview(st: Record<string, Any>, rng: string, timeout?: number) {
  const { token, act } = metaAds(st);
  const [acc, ins] = await Promise.all([
    graph(token, act, { fields: "name,currency,account_status" }, { timeout }),
    graph(token, `${act}/insights`, { fields: INSIGHT_FIELDS, date_preset: META_PRESET[rng], level: "account" }, { timeout }),
  ]);
  return { range: rng, account: { id: act, name: acc.name || "", currency: acc.currency || "INR", status: acc.account_status ?? null }, ...mapInsights(ins.data?.[0]) };
}
const minorToRupees = (v: unknown) => (v === undefined || v === null || v === "" ? null : fromPaise(Number(v) || 0));

/* ---------- Google Ads ---------- */
function gadsReady(g: Any) { return !!(g.developer_token && g.customer_id && g.oauth_refresh_token && g.client_id && g.client_secret); }
function gadsVersion(g: Any) { return g.api_version || env("GOOGLE_ADS_API_VERSION") || "v26"; }
async function gadsToken(g: Any): Promise<string> {
  const j = await http("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: g.client_id, client_secret: g.client_secret, refresh_token: g.oauth_refresh_token, grant_type: "refresh_token" }),
  }, "Google sign-in");
  if (!j.access_token) throw new AppErr("provider_error", 502, "Google sign-in: no access token returned");
  return j.access_token;
}
async function gadsCall(g: Any, path: string, body: unknown, token?: string) {
  token = token || await gadsToken(g);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, "developer-token": g.developer_token, "Content-Type": "application/json" };
  if (g.login_customer_id) headers["login-customer-id"] = g.login_customer_id;
  return http(`https://googleads.googleapis.com/${gadsVersion(g)}/customers/${g.customer_id}/${path}`, { method: "POST", headers, body: JSON.stringify(body) }, "Google Ads");
}
const GADS_DURING: Record<string, string> = { today: "TODAY", "7d": "LAST_7_DAYS", "30d": "LAST_30_DAYS" };

/* ---------- WhatsApp ---------- */
function waConf(st: Record<string, Any>) {
  const w = st.whatsapp;
  if (!w.token || !w.phone_number_id) throw notConnected("WhatsApp");
  return w;
}
const waId = (v: unknown) => {
  const t = String(v ?? "").replace(/[\s+()-]/g, "");
  if (!/^\d{6,20}$/.test(t)) throw bad("wa_id must be the customer's phone number with country code");
  return t;
};
const WA_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
async function hmacHex(secret: string, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function waBody(m: Any): { body: string; media_id: string | null } {
  const t = m.type;
  const media = m[t] && typeof m[t] === "object" ? m[t] : {};
  switch (t) {
    case "text": return { body: s(m.text?.body, 4096), media_id: null };
    case "image": case "video": case "audio": case "document": case "sticker":
      return { body: s(media.caption || media.filename || `[${t}]`, 1024), media_id: media.id || null };
    case "location": return { body: s(`[location] ${media.name || ""} ${media.latitude ?? ""},${media.longitude ?? ""}`.trim(), 500), media_id: null };
    case "button": return { body: s(m.button?.text, 500), media_id: null };
    case "interactive": return { body: s(m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || "[interactive]", 500), media_id: null };
    case "reaction": return { body: s(`[reaction] ${m.reaction?.emoji || ""}`, 50), media_id: null };
    case "contacts": return { body: "[contact card]", media_id: null };
    default: return { body: `[${s(t || "message", 30)}]`, media_id: null };
  }
}
async function waWebhook(req: Request, url: URL): Promise<Response> {
  const text = (body: string, status: number) => new Response(body, { status, headers: { ...CORS, "Content-Type": "text/plain" } });
  const st = await loadSettings();
  const w = st.whatsapp;
  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode"), tok = url.searchParams.get("hub.verify_token"), ch = url.searchParams.get("hub.challenge") || "";
    if (mode === "subscribe" && w.verify_token && tok && safeEqual(tok, String(w.verify_token))) return text(ch, 200);
    return text("forbidden", 403);
  }
  if (req.method !== "POST") return text("method not allowed", 405);
  const raw = await req.text();
  if (w.app_secret) {
    const sig = req.headers.get("x-hub-signature-256") || "";
    const want = "sha256=" + await hmacHex(String(w.app_secret), raw);
    if (!safeEqual(sig, want)) return text("bad signature", 401);
  }
  let j: Any;
  try { j = JSON.parse(raw); } catch { return text("bad json", 400); }
  let stored = 0, statuses = 0;
  for (const entry of Array.isArray(j?.entry) ? j.entry : []) {
    for (const ch of Array.isArray(entry?.changes) ? entry.changes : []) {
      const v = ch?.value || {};
      if (w.phone_number_id && v.metadata?.phone_number_id && String(v.metadata.phone_number_id) !== String(w.phone_number_id)) continue;
      const names: Record<string, string> = {};
      for (const c of Array.isArray(v.contacts) ? v.contacts : []) if (c?.wa_id) names[String(c.wa_id)] = s(c.profile?.name, 80);
      const rows = (Array.isArray(v.messages) ? v.messages : []).filter((m: Any) => m?.id && m?.from).map((m: Any) => {
        const { body, media_id } = waBody(m);
        const ts = Number(m.timestamp);
        return {
          wa_id: s(m.from, 20), name: names[String(m.from)] || null, direction: "in", body, type: s(m.type, 20) || "text",
          media_id, status: "unread", wamid: s(m.id, 200), created_at: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : new Date().toISOString(),
        };
      });
      if (rows.length) {
        await run(db().from("wa_messages").upsert(rows, { onConflict: "wamid", ignoreDuplicates: true }));
        stored += rows.length;
      }
      for (const stt of Array.isArray(v.statuses) ? v.statuses : []) {
        if (!stt?.id || !WA_RANK[stt.status]) continue;
        const { data } = await run(db().from("wa_messages").select("id,status").eq("wamid", s(stt.id, 200)).limit(1));
        const row = data?.[0];
        if (!row || (WA_RANK[row.status] || 0) >= WA_RANK[stt.status]) continue;
        const patch: Any = { status: stt.status };
        if (stt.status === "failed") patch.error = s(stt.errors?.[0]?.error_data?.details || stt.errors?.[0]?.title || stt.errors?.[0]?.message || "failed", 500);
        await run(db().from("wa_messages").update(patch).eq("id", row.id));
        statuses++;
      }
    }
  }
  return out({ ok: true, stored, statuses });
}

/* ============================== AI ============================== */
async function creditBalance(): Promise<number> {
  const rows = await fetchAll(() => db().from("ai_credits_log").select("id,delta").order("id", { ascending: true }));
  if (!rows.length) {
    await run(db().from("ai_credits_log").insert({ delta: START_CREDITS, reason: "Starting balance" }));
    return START_CREDITS;
  }
  return rows.reduce((t, r) => t + (Number(r.delta) || 0), 0);
}
async function addCredits(delta: number, reason: string): Promise<number> {
  await creditBalance(); // makes sure the starting balance exists
  await run(db().from("ai_credits_log").insert({ delta, reason: s(reason, 200) }));
  const bal = await creditBalance();
  await db().from("settings").upsert({ key: "ai", value: { credits: bal }, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return bal;
}
async function gemini(prompt: string, system: string): Promise<string> {
  const key = env("GEMINI_API_KEY");
  if (!key) throw new AppErr("ai_not_ready", 503, "The AI key is not set on the server");
  const model = env("GEMINI_MODEL") || "gemini-flash-latest";
  const j = await http(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST", timeout: 90000,
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.6, maxOutputTokens: 8192, responseMimeType: "application/json" },
    }),
  }, "Gemini");
  return (j.candidates?.[0]?.content?.parts || []).map((p: Any) => p.text || "").join("").trim();
}
const AI_SYSTEM = `You write teaching and marketing content for ${SCHOOL_NAME}, a home-study interior design school teaching since 1989.
Write in simple Indian English for Indian students: short sentences, practical, step by step, metric units (mm, m) with feet where useful, Indian homes, materials and prices in rupees where relevant.
Stay strictly within the interior design syllabus: drafting and drawing, scale, space planning, furniture layout, ergonomics, colour, lighting, materials and finishes, soft furnishings, kitchens, bathrooms, bedrooms, living rooms, offices, retail, estimation and costing, and running a design practice. If the topic is outside interior design, choose the closest interior design angle.
Never mention any city or location of the school, never mention a number of years (only "since 1989" is allowed), never invent fees, dates, phone numbers or promises.
Return one JSON object only, exactly in the shape asked. Plain text inside strings, no markdown symbols.`;
const AI_SHAPES: Record<string, string> = {
  lesson: `{"title": string, "summary": string (2-3 sentences), "sections": [{"heading": string, "body": string (80-160 words)}] (4-6 items), "key_points": [string] (5-7), "exercise": string (a short practice exercise), "assignment": {"task": string, "deliverables": [string] (3-5), "rubric": [{"c": string (criterion), "w": integer (weight %)}] (4-5 items, weights add up to 100)}}`,
  quiz: `{"title": string, "questions": [{"q": string, "options": [4 strings], "answer_index": integer 0-3, "explain": string (one sentence)}] (8 questions, mixed difficulty, answers spread across positions)}`,
  video_script: `{"title": string, "duration_sec": integer (45-120), "scenes": [{"visual": string (what is shown), "voiceover": string (what is said), "on_screen_text": string (max 8 words)}] (5-8 scenes; first scene is a hook, last scene invites viewers to learn with ${SCHOOL_NAME})}`,
  post: `{"platform": string, "caption": string (60-150 words, friendly, ends with a call to action to learn with ${SCHOOL_NAME}), "hashtags": [string] (8-12, each starting with #)}`,
};
const strArr = (v: unknown, n: number, max = 600) => (Array.isArray(v) ? v : []).map((x) => s(x, max).trim()).filter(Boolean).slice(0, n);
function normalizeAi(kind: string, o: Any, platform: string): Any {
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("not an object");
  if (kind === "lesson") {
    const sections = (Array.isArray(o.sections) ? o.sections : []).map((x: Any) => ({ heading: s(x?.heading, 200).trim(), body: s(x?.body, 4000).trim() }))
      .filter((x: Any) => x.heading && x.body).slice(0, 12);
    if (!s(o.title).trim() || !sections.length) throw new Error("lesson missing title/sections");
    const a = o.assignment || {};
    let rubric = (Array.isArray(a.rubric) ? a.rubric : []).map((r: Any) => ({ c: s(r?.c ?? r?.criterion, 200).trim(), w: Math.max(0, Math.round(Number(r?.w ?? r?.weight) || 0)) }))
      .filter((r: Any) => r.c).slice(0, 8);
    const tot = rubric.reduce((t: number, r: Any) => t + r.w, 0);
    if (rubric.length && tot !== 100) { // rescale so weights add up to 100
      rubric = rubric.map((r: Any) => ({ ...r, w: tot ? Math.round((r.w / tot) * 100) : Math.floor(100 / rubric.length) }));
      const diff = 100 - rubric.reduce((t: number, r: Any) => t + r.w, 0);
      rubric[0].w += diff;
    }
    return {
      title: s(o.title, 200).trim(), summary: s(o.summary, 1000).trim(), sections, key_points: strArr(o.key_points, 10),
      exercise: s(o.exercise, 2000).trim(),
      assignment: { task: s(a.task, 2000).trim(), deliverables: strArr(a.deliverables, 8), rubric },
    };
  }
  if (kind === "quiz") {
    const questions = (Array.isArray(o.questions) ? o.questions : []).map((x: Any) => ({
      q: s(x?.q ?? x?.question, 500).trim(), options: strArr(x?.options, 4, 300),
      answer_index: Number(x?.answer_index), explain: s(x?.explain, 600).trim(),
    })).filter((x: Any) => x.q && x.options.length === 4 && Number.isInteger(x.answer_index) && x.answer_index >= 0 && x.answer_index <= 3).slice(0, 20);
    if (!questions.length) throw new Error("quiz has no valid questions");
    return { title: s(o.title, 200).trim() || "Quiz", questions };
  }
  if (kind === "video_script") {
    const scenes = (Array.isArray(o.scenes) ? o.scenes : []).map((x: Any) => ({
      visual: s(x?.visual, 600).trim(), voiceover: s(x?.voiceover, 1200).trim(), on_screen_text: s(x?.on_screen_text, 120).trim(),
    })).filter((x: Any) => x.visual || x.voiceover).slice(0, 15);
    if (!scenes.length) throw new Error("script has no scenes");
    const d = Math.round(Number(o.duration_sec) || 0);
    return { title: s(o.title, 200).trim() || "Video script", duration_sec: d > 0 && d <= 600 ? d : scenes.length * 10, scenes };
  }
  const caption = s(o.caption, 3000).trim();
  if (!caption) throw new Error("post has no caption");
  const hashtags = strArr(o.hashtags, 15, 60).map((h) => "#" + h.replace(/^#+/, "").replace(/\s+/g, "")).filter((h) => h.length > 1);
  return { platform: s(o.platform, 30).trim() || platform, caption, hashtags };
}
const BANNED = /chennai|egmore|\b35\+?\s*years\b|thirty[- ]five years/i;

/* ============================== misc ============================== */
function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
const SUB_LIST_COLS = "id,created_at,name,phone,kind,task,unit_title,unit_n,ai_score,teacher_score,review_status,status,attempt";

/* ============================== handler ============================== */
export async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  let act = "";
  try {
    if (url.searchParams.get("wa") === "1") return await waWebhook(req, url);
    if (req.method !== "POST") return out({ error: "bad_input", detail: "Use POST with a JSON body" }, 405);
    let b: Record<string, Any>;
    try { b = await req.json(); } catch { return out({ error: "bad_input", detail: "Body must be JSON" }, 400); }
    if (!b || typeof b !== "object" || Array.isArray(b)) return out({ error: "bad_input", detail: "Body must be a JSON object" }, 400);
    act = s(b.action, 40);

    /* ---------------- public (student app) ---------------- */
    if (act === "work_upload_url") {
      const dev = device(b.device);
      oneOf(b.kind, "kind", ["video"] as const);
      const ext = oneOf(String(b.ext ?? "").toLowerCase().replace(/^\./, ""), "ext", ["mp4", "webm", "mov"] as const);
      const path = `video/${dev}/${crypto.randomUUID()}.${ext}`;
      const { data } = await run(db().storage.from("submissions").createSignedUploadUrl(path));
      return out({ path: data?.path || path, signedUrl: data?.signedUrl, token: data?.token });
    }
    if (act === "work_submit") {
      const dev = device(b.device);
      const kind = oneOf(b.kind, "kind", ["video", "text"] as const);
      const row: Any = {
        device: dev, name: str(b.name, "name", { max: 80 }), phone: phone(b.phone), unit_n: num(b.unit_n, "unit_n", { int: true, min: 0, max: 999 }),
        unit_title: str(b.unit_title, "unit_title", { max: 200 }), task: str(b.task, "task", { max: 500, required: true }),
        kind, status: "submitted", review_status: null, attempt: 1, images: [],
      };
      if (kind === "text") {
        if (typeof b.text_answer !== "string" || !b.text_answer.trim()) throw bad("text_answer is required");
        if (b.text_answer.length > 5000) throw bad("text_answer is too long (max 5000 characters)");
        row.text_answer = b.text_answer.trim();
      } else {
        const vp = str(b.video_path, "video_path", { max: 200, required: true });
        if (!new RegExp(`^video/${dev}/[0-9a-f-]{36}\\.(mp4|webm|mov)$`).test(vp)) throw bad("video_path is not a valid upload for this device");
        row.video_path = vp;
      }
      const parent = optUuid(b.parent_id, "parent_id");
      if (parent) {
        const { data } = await run(db().from("submissions").select("id,device,attempt").eq("id", parent).maybeSingle());
        if (!data || data.device !== dev) throw bad("parent_id was not found for this device");
        row.parent_id = parent;
        row.attempt = Math.max(1, Number(data.attempt) || 1) + 1;
      }
      const { data } = await run(db().from("submissions").insert(row).select("id,created_at,attempt").single());
      return out({ id: data.id, created_at: data.created_at, attempt: data.attempt });
    }
    if (act === "my_work") {
      const dev = device(b.device);
      const { data } = await run(db().from("submissions")
        .select("id,created_at,kind,task,unit_n,unit_title,ai_score,teacher_score,teacher_note,review_status,status,attempt,parent_id")
        .eq("device", dev).order("created_at", { ascending: false }).limit(100));
      return out({ items: (data || []).map((r: Any) => ({ ...r, kind: r.kind || "photo", task: r.task || r.unit_title || "" })) });
    }
    if (act === "ping") return out({ ok: true, ai: !!env("GEMINI_API_KEY"), db: !!SRK(), admin: !!env("ADMIN_PIN") });

    /* ---------------- admin (pin) ---------------- */
    const PIN = env("ADMIN_PIN");
    if (!PIN || !safeEqual(s(b.pin, 64), PIN)) {
      await new Promise((r) => setTimeout(r, 250)); // slow down guessing
      return out({ error: "bad_pin" }, 401);
    }

    switch (act) {
      case "login": return out({ ok: true, school: SCHOOL_NAME });

      case "overview": {
        const sb = db();
        const cnt = async (q: Any) => (await run(q)).count || 0;
        const head = (t: string) => sb.from(t).select("id", { count: "exact", head: true });
        const monthStart = istStart(istDay(new Date()).slice(0, 8) + "01").toISOString();
        const today = istDay(new Date());
        const [total, enrolled, trial, free, new7d, pending, reviewed7d, unread, pays, dues, st] = await Promise.all([
          cnt(head("students_access")), cnt(head("students_access").eq("status", "enrolled")),
          cnt(head("students_access").eq("status", "trial")), cnt(head("students_access").eq("status", "free")),
          cnt(head("students_access").gte("created_at", daysAgo(7))),
          cnt(head("submissions").is("review_status", null).neq("status", "reviewed")),
          cnt(head("submissions").gte("reviewed_at", daysAgo(7))),
          cnt(head("wa_messages").eq("direction", "in").eq("status", "unread")),
          fetchAll(() => sb.from("payments").select("id,amount,paid_at").order("paid_at", { ascending: false })),
          fetchAll(() => sb.from("dues").select("id,amount,due_date").eq("status", "due").order("due_date", { ascending: true })),
          loadSettings(),
        ]);
        const ads: Any = { connected: !!(st.meta.token && st.meta.ad_account_id) || gadsReady(st.google_ads) };
        if (st.meta.token && st.meta.ad_account_id) {
          try { const m = await metaOverview(st, "7d", 8000); ads.spend_7d = m.spend; ads.leads_7d = m.leads; ads.currency = m.account.currency; }
          catch (e) { ads.error = (e as AppErr).detail || (e as Error).message; }
        }
        return out({
          students: { total, enrolled, trial, free, new7d },
          submissions: { pending, reviewed7d },
          fees: {
            collected_month: sumBy(pays.filter((p) => new Date(p.paid_at).toISOString() >= monthStart), "amount"),
            collected_total: sumBy(pays, "amount"), due_total: sumBy(dues, "amount"),
            overdue_count: dues.filter((d) => String(d.due_date) < today).length,
          },
          wa: { unread }, ads, credits: await creditBalance(),
        });
      }

      /* ---------- submissions ---------- */
      case "submissions_list": {
        const status = oneOf(b.status, "status", ["pending", "approved", "reassigned", "all"] as const, "all");
        const q = safeQ(b.q);
        let query = db().from("submissions").select(SUB_LIST_COLS);
        if (status === "pending") query = query.is("review_status", null).neq("status", "reviewed");
        else if (status !== "all") query = query.eq("review_status", status);
        if (q) query = query.or(`name.ilike.%${q}%,phone.ilike.%${q}%,task.ilike.%${q}%,unit_title.ilike.%${q}%`);
        const { data } = await run(query.order("created_at", { ascending: status === "pending" }).limit(300));
        return out({ items: (data || []).map((r: Any) => ({ ...r, kind: r.kind || "photo", task: r.task || r.unit_title || "", attempt: r.attempt || 1 })) });
      }
      case "submission_get": {
        const id = uuid(b.id);
        const { data: r } = await run(db().from("submissions").select("*").eq("id", id).maybeSingle());
        if (!r) throw new AppErr("bad_input", 404, "Submission not found");
        const bucket = db().storage.from("submissions");
        const urls: string[] = [];
        for (const p of Array.isArray(r.images) ? r.images : []) {
          const { data: u } = await bucket.createSignedUrl(p, 3600);
          if (u?.signedUrl) urls.push(u.signedUrl);
        }
        let video_url: string | null = null;
        if (r.video_path) { const { data: u } = await bucket.createSignedUrl(r.video_path, 3600); video_url = u?.signedUrl || null; }
        return out({ ...r, kind: r.kind || "photo", task: r.task || r.unit_title || "", attempt: r.attempt || 1, urls, video_url, text_answer: r.text_answer || null, ai: r.ai || null });
      }
      case "submission_review": {
        const id = uuid(b.id);
        const decision = oneOf(b.decision, "decision", ["approve", "reassign"] as const);
        const score = num(b.score, "score", { int: true, min: 0, max: 100, required: decision === "approve" });
        const comment = str(b.comment, "comment", { max: 2000, required: decision === "reassign" });
        const patch: Any = {
          teacher_note: comment, review_status: decision === "approve" ? "approved" : "reassigned",
          status: decision === "approve" ? "reviewed" : "reassigned", reviewed_at: new Date().toISOString(),
          reassign_note: decision === "reassign" ? comment : null,
        };
        if (score !== null) patch.teacher_score = score;
        const { data } = await run(db().from("submissions").update(patch).eq("id", id).select("id,name,task,unit_title,teacher_score,teacher_note,review_status,status,reviewed_at"));
        if (!data?.length) throw new AppErr("bad_input", 404, "Submission not found");
        await audit("submission_review", { id, decision, score, comment: s(comment, 300), student: data[0].name });
        return out({ ok: true, item: data[0] });
      }

      /* ---------- students ---------- */
      case "students_list": {
        const status = oneOf(b.status, "status", ["trial", "free", "enrolled", "all"] as const, "all");
        const q = safeQ(b.q);
        const sb = db();
        const [students, pays, dues] = await Promise.all([
          fetchAll(() => {
            let x = sb.from("students_access").select("*");
            if (status !== "all") x = x.eq("status", status);
            if (q) x = x.or(`name.ilike.%${q}%,phone.ilike.%${q}%,city.ilike.%${q}%`);
            return x.order("created_at", { ascending: false });
          }, 5000),
          fetchAll(() => sb.from("payments").select("id,student_device,phone,amount").order("paid_at", { ascending: false })),
          fetchAll(() => sb.from("dues").select("id,student_device,phone,amount").eq("status", "due").order("due_date", { ascending: true })),
        ]);
        const match = (row: Any, st: Any) => (row.student_device && row.student_device === st.device) ||
          (!row.student_device && phoneKey(row.phone).length >= 6 && phoneKey(row.phone) === phoneKey(st.phone));
        const items = students.map((st) => {
          const p = pays.filter((r) => match(r, st)), d = dues.filter((r) => match(r, st));
          return { ...st, total_paid: sumBy(p, "amount"), payments_count: p.length, total_due: sumBy(d, "amount") };
        });
        return out({ items, total: items.length });
      }
      case "student_get": {
        const dev = device(b.device);
        const sb = db();
        const { data: st } = await run(sb.from("students_access").select("*").eq("device", dev).maybeSingle());
        if (!st) throw new AppErr("bad_input", 404, "Student not found");
        const pk = phoneKey(st.phone);
        const or = (col: string) => pk.length >= 6 ? `student_device.eq.${dev},${col}.ilike.%${pk}%` : `student_device.eq.${dev}`;
        const [p, d, subs] = await Promise.all([
          run(sb.from("payments").select("*").or(or("phone")).order("paid_at", { ascending: false }).limit(200)),
          run(sb.from("dues").select("*").or(or("phone")).order("due_date", { ascending: true }).limit(200)),
          run(sb.from("submissions").select(SUB_LIST_COLS).eq("device", dev).order("created_at", { ascending: false }).limit(100)),
        ]);
        return out({ student: st, payments: p.data || [], dues: d.data || [], submissions: (subs.data || []).map((r: Any) => ({ ...r, kind: r.kind || "photo", task: r.task || r.unit_title || "" })) });
      }

      /* ---------- fees ---------- */
      case "payment_add": {
        const st = await loadSettings();
        const biz = st.business;
        const amount = round2(num(b.amount, "amount", { required: true, min: 1, max: 10000000 })!);
        const paidAt = b.paid_at ? new Date(String(b.paid_at)) : new Date();
        if (isNaN(paidAt.getTime())) throw bad("paid_at must be a date");
        if (paidAt.getTime() > Date.now() + 2 * 86400000) throw bad("paid_at cannot be in the future");
        if (paidAt.getUTCFullYear() < 2000) throw bad("paid_at is too old");
        const sstate = str(b.student_state, "student_state", { max: 60 });
        if (sstate && !stateCode(sstate)) throw bad("student_state is not an Indian state name or code");
        const dueId = optUuid(b.due_id, "due_id");
        const rate = gstRate(biz);
        const split = splitGst(amount, rate);
        const base: Any = {
          student_device: device(b.student_device, false) || null, student_name: str(b.student_name, "student_name", { max: 80, required: true }),
          phone: phone(b.phone) || null, course: str(b.course, "course", { max: 120 }) || null,
          plan: oneOf(b.plan, "plan", ["full", "instalment"] as const, "full"), amount: split.amount, gst_rate: rate,
          taxable: split.taxable, gst: split.gst, method: oneOf(b.method, "method", ["upi", "bank", "cash", "other"] as const, "upi"),
          utr: str(b.utr, "utr", { max: 60 }) || null, paid_at: paidAt.toISOString(), note: str(b.note, "note", { max: 500 }) || null,
          student_state: sstate || null,
        };
        if (dueId) {
          const { data: due } = await run(db().from("dues").select("id,status").eq("id", dueId).maybeSingle());
          if (!due) throw bad("due_id was not found");
          if (due.status !== "due") throw bad(`That due is already ${due.status}`);
        }
        const fy = fyOf(paidAt);
        const pre = prefixFor(String(biz.invoice_prefix || BUSINESS_DEFAULT.invoice_prefix), fy);
        let payment: Any = null, tried = 0;
        for (let attempt = 0; attempt < 8 && !payment; attempt++) {
          const { data: last } = await run(db().from("payments").select("inv_seq").eq("fy", fy).not("inv_seq", "is", null)
            .order("inv_seq", { ascending: false }).limit(1));
          const seq = Math.max((Number(last?.[0]?.inv_seq) || 0) + 1, tried + 1); // after a clash never retry the same number
          tried = seq;
          const r = await db().from("payments").insert({ ...base, fy, inv_seq: seq, invoice_no: pre + String(seq).padStart(4, "0") }).select("*").single();
          if (!r.error) payment = r.data;
          else if (r.error.code !== "23505") throw new AppErr("server_error", 500, "Database: " + r.error.message);
        }
        if (!payment) throw new AppErr("server_error", 500, "Could not get a free invoice number, please try again");
        if (dueId) await run(db().from("dues").update({ status: "paid", payment_id: payment.id }).eq("id", dueId).eq("status", "due"));
        await audit("payment_add", { id: payment.id, invoice_no: payment.invoice_no, amount: payment.amount, student: payment.student_name, due_id: dueId });
        return out({ payment, tax: taxOf(payment, biz) });
      }
      case "payments_list": {
        const from = dateStr(b.from, "from"), to = dateStr(b.to, "to"), q = safeQ(b.q);
        if (from && to && from > to) throw bad("from must be before to");
        const items = await fetchAll(() => {
          let x = db().from("payments").select("*");
          if (from) x = x.gte("paid_at", istStart(from).toISOString());
          if (to) x = x.lt("paid_at", new Date(istStart(to).getTime() + 86400000).toISOString());
          if (q) x = x.or(`student_name.ilike.%${q}%,phone.ilike.%${q}%,invoice_no.ilike.%${q}%,utr.ilike.%${q}%,course.ilike.%${q}%`);
          return x.order("paid_at", { ascending: false });
        });
        return out({ items, totals: { amount: sumBy(items, "amount"), taxable: sumBy(items, "taxable"), gst: sumBy(items, "gst"), count: items.length } });
      }
      case "dues_add": {
        const row = {
          student_device: device(b.student_device, false) || null, student_name: str(b.student_name, "student_name", { max: 80, required: true }),
          phone: phone(b.phone) || null, course: str(b.course, "course", { max: 120 }) || null,
          amount: round2(num(b.amount, "amount", { required: true, min: 1, max: 10000000 })!), due_date: dateStr(b.due_date, "due_date", true),
          note: str(b.note, "note", { max: 500 }) || null, status: "due",
        };
        const { data } = await run(db().from("dues").insert(row).select("*").single());
        await audit("dues_add", { id: data.id, amount: data.amount, due_date: data.due_date, student: data.student_name });
        return out({ due: data });
      }
      case "dues_list": {
        const status = oneOf(b.status, "status", ["due", "paid", "waived", "overdue", "all"] as const, "all");
        const today = istDay(new Date());
        const items = await fetchAll(() => {
          let x = db().from("dues").select("*");
          if (status === "overdue") x = x.eq("status", "due").lt("due_date", today);
          else if (status !== "all") x = x.eq("status", status);
          return x.order("due_date", { ascending: true });
        });
        const rows = items.map((d) => ({ ...d, overdue: d.status === "due" && String(d.due_date) < today }));
        const open = rows.filter((d) => d.status === "due");
        return out({ items: rows, totals: { due: sumBy(open, "amount"), overdue: sumBy(open.filter((d) => d.overdue), "amount"), overdue_count: open.filter((d) => d.overdue).length } });
      }
      case "due_update": {
        const id = uuid(b.id);
        const status = oneOf(b.status, "status", ["due", "paid", "waived"] as const);
        const { data } = await run(db().from("dues").update({ status }).eq("id", id).select("*"));
        if (!data?.length) throw new AppErr("bad_input", 404, "Due not found");
        await audit("due_update", { id, status, amount: data[0].amount, student: data[0].student_name });
        return out({ due: data[0] });
      }
      case "invoice_get": {
        const id = uuid(b.id);
        const [{ data: p }, st] = await Promise.all([run(db().from("payments").select("*").eq("id", id).maybeSingle()), loadSettings()]);
        if (!p) throw new AppErr("bad_input", 404, "Payment not found");
        const biz = st.business;
        return out({
          payment: p, business: { ...biz, gst_rate: gstRate(biz), place_of_supply: placeOfSupply(bizStateCode(biz)) },
          tax: taxOf(p, biz), amount_words: amountInWords(Number(p.amount)),
          gst_registered: biz.gst_registered !== false && !!biz.gstin, doc_type: Number(p.gst_rate) > 0 && biz.gstin ? "tax_invoice" : "receipt",
        });
      }
      case "gst_summary": case "gst_csv": {
        const month = str(b.month, "month", { required: true, max: 7 });
        const [fromIso, toIso] = monthRange(month);
        const [pays, st] = await Promise.all([
          fetchAll(() => db().from("payments").select("*").gte("paid_at", fromIso).lt("paid_at", toIso).order("paid_at", { ascending: true })),
          loadSettings(),
        ]);
        const biz = st.business;
        const rows = pays.map((p) => {
          const t = taxOf(p, biz);
          return { id: p.id, invoice_no: p.invoice_no, paid_at: p.paid_at, date: istDay(new Date(p.paid_at)), student_name: p.student_name, phone: p.phone,
            course: p.course, method: p.method, utr: p.utr, place_of_supply: t.place_of_supply, rate: t.rate, taxable: t.taxable,
            cgst: t.cgst, sgst: t.sgst, igst: t.igst, gst: t.gst, total: t.total };
        });
        const tot = (k: string) => sumBy(rows, k);
        const summary = {
          month, gst_registered: biz.gst_registered !== false, gstin: biz.gstin || "", count: rows.length,
          taxable: tot("taxable"), cgst: tot("cgst"), sgst: tot("sgst"), igst: tot("igst"), gst: tot("gst"), total: tot("total"),
        };
        if (act === "gst_summary") return out({ ...summary, rows });
        // GSTR-1 B2CS (B2C small) summary — one line per place of supply and rate, taxable supplies only
        const groups = new Map<string, { pos: string; rate: number; taxable: number }>();
        for (const r of rows) {
          if (!(r.rate > 0)) continue;
          const k = `${r.place_of_supply}|${r.rate}`;
          const g = groups.get(k) || { pos: r.place_of_supply, rate: r.rate, taxable: 0 };
          g.taxable = round2(g.taxable + r.taxable);
          groups.set(k, g);
        }
        const csv = [csvRow(["Type", "Place Of Supply", "Rate", "Applicable % of Tax Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"]),
          ...[...groups.values()].sort((a, c) => a.pos.localeCompare(c.pos) || a.rate - c.rate)
            .map((g) => csvRow(["OE", g.pos, g.rate, "", g.taxable.toFixed(2), "0.00", ""]))].join("\r\n") + "\r\n";
        const register_csv = [csvRow(["Invoice No", "Date", "Student", "Phone", "Course", "Place Of Supply", "Rate", "Taxable", "CGST", "SGST", "IGST", "Total", "Method", "UTR"]),
          ...rows.map((r) => csvRow([r.invoice_no, r.date, r.student_name, r.phone, r.course, r.place_of_supply, r.rate, r.taxable.toFixed(2),
            r.cgst.toFixed(2), r.sgst.toFixed(2), r.igst.toFixed(2), r.total.toFixed(2), r.method, r.utr]))].join("\r\n") + "\r\n";
        return out({ ...summary, csv, register_csv, filename: `GSTR1-B2CS-${month}.csv`, register_filename: `Invoice-register-${month}.csv` });
      }

      /* ---------- settings ---------- */
      case "settings_get": return out(await settingsView());
      case "settings_save": {
        const key = oneOf(b.key, "key", ["business", "meta", "youtube", "google_ads", "whatsapp"] as const);
        const value = b.value;
        if (!value || typeof value !== "object" || Array.isArray(value)) throw bad("value must be an object");
        const st = await loadSettings();
        const old = key === "business" ? { ...st.business } : { ...st[key] };
        const next: Any = { ...old };
        const changed: string[] = [], ignored: string[] = [];
        for (const [f, raw] of Object.entries(value)) {
          const def = FIELDS[key][f];
          if (!def) { ignored.push(f); continue; }
          if (def.secret) {
            if (raw === undefined || raw === "" || (typeof raw === "string" && raw.startsWith("••"))) continue; // keep old secret
            if (raw === null) { if (next[f]) { delete next[f]; changed.push(f); } continue; }
            const v = str(raw, f, { max: def.max });
            if (/\s/.test(v)) throw bad(`${f} must not contain spaces`);
            next[f] = v; changed.push(f);
            continue;
          }
          if (raw === undefined) continue;
          if (def.type === "bool") {
            if (typeof raw !== "boolean") throw bad(`${f} must be true or false`);
            next[f] = raw;
          } else if (def.type === "num") {
            if (raw === null || raw === "") { delete next[f]; changed.push(f); continue; }
            const n = num(raw, f)!;
            if (![0, 5, 12, 18, 28].includes(n)) throw bad(`${f} must be 0, 5, 12, 18 or 28`);
            next[f] = n;
          } else {
            const v = raw === null ? "" : str(raw, f, { max: def.max });
            next[f] = def.norm ? def.norm(v) : v;
          }
          changed.push(f);
        }
        if (key === "business") {
          if (!next.invoice_prefix) next.invoice_prefix = BUSINESS_DEFAULT.invoice_prefix;
          if (!next.hsn_sac) next.hsn_sac = BUSINESS_DEFAULT.hsn_sac;
          if (!next.name) next.name = SCHOOL_NAME;
          if (!next.state_code && next.gstin) next.state_code = next.gstin.slice(0, 2);
          if (!next.state_code && next.state) next.state_code = stateCode(next.state);
          if (next.state_code && !next.state && STATES[next.state_code]) next.state = STATES[next.state_code];
          if (next.state_code && next.gstin && next.gstin.slice(0, 2) !== next.state_code) throw bad("The first 2 digits of the GSTIN must match the state code");
          for (const k of Object.keys(next)) if (!(k in FIELDS.business)) delete next[k];
        }
        await run(db().from("settings").upsert({ key, value: next, updated_at: new Date().toISOString() }, { onConflict: "key" }));
        await audit("settings_save", { key, changed: [...new Set(changed)] }); // never log values (secrets)
        st[key] = next;
        return out({ ok: true, changed: [...new Set(changed)], ignored, ...(await settingsView(st)) });
      }
      case "integrations_test": {
        const name = oneOf(b.name, "name", ["meta", "youtube", "google_ads", "whatsapp"] as const);
        const st = await loadSettings();
        try {
          let info: Any;
          if (name === "meta") {
            if (!st.meta.token) throw notConnected("Meta");
            const me = await graph(st.meta.token, "me", { fields: "id,name" });
            info = { user: me.name || me.id };
            if (st.meta.ad_account_id) {
              const a = await graph(st.meta.token, `act_${st.meta.ad_account_id}`, { fields: "name,currency,account_status" });
              info.ad_account = { name: a.name, currency: a.currency, status: a.account_status };
            }
          } else if (name === "youtube") {
            if (!st.youtube.api_key || !st.youtube.channel_id) throw notConnected("YouTube");
            const ch = await ytChannel(st.youtube);
            info = { channel: ch.snippet?.title, subscribers: Number(ch.statistics?.subscriberCount) || 0 };
          } else if (name === "google_ads") {
            if (!gadsReady(st.google_ads)) throw notConnected("Google Ads");
            const r = await gadsCall(st.google_ads, "googleAds:searchStream", { query: "SELECT customer.id, customer.descriptive_name, customer.currency_code FROM customer LIMIT 1" });
            const c = (Array.isArray(r) ? r : [r]).flatMap((x: Any) => x?.results || [])[0]?.customer || {};
            info = { customer: c.descriptiveName || c.id || st.google_ads.customer_id, currency: c.currencyCode || "" };
          } else {
            const w = waConf(st);
            const p = await graph(w.token, w.phone_number_id, { fields: "display_phone_number,verified_name,quality_rating" });
            info = { number: p.display_phone_number, name: p.verified_name, quality: p.quality_rating };
          }
          await audit("integrations_test", { name, ok: true });
          return out({ ok: true, info });
        } catch (e) {
          if (!(e instanceof AppErr) || !["not_connected", "provider_error"].includes(e.code)) throw e;
          await audit("integrations_test", { name, ok: false, code: e.code });
          return out({ ok: false, code: e.code, error: e.detail || e.code });
        }
      }

      /* ---------- Meta ---------- */
      case "meta_overview": return out(await metaOverview(await loadSettings(), range(b.range)));
      case "meta_campaigns": {
        const rng = range(b.range);
        const { token, act: account } = metaAds(await loadSettings());
        const j = await graph(token, `${account}/campaigns`, {
          fields: `id,name,status,effective_status,objective,daily_budget,lifetime_budget,insights.date_preset(${META_PRESET[rng]}){${INSIGHT_FIELDS}}`,
          limit: "100",
        });
        const items = (j.data || []).map((c: Any) => ({
          id: c.id, name: c.name, status: c.status, effective_status: c.effective_status, objective: c.objective,
          daily_budget: minorToRupees(c.daily_budget), lifetime_budget: minorToRupees(c.lifetime_budget),
          budget_level: c.daily_budget || c.lifetime_budget ? "campaign" : "adset",
          insights: mapInsights(c.insights?.data?.[0]),
        }));
        return out({ range: rng, items });
      }
      case "meta_campaign_update": {
        const id = str(b.id, "id", { required: true, max: 30 });
        if (!/^\d{5,25}$/.test(id)) throw bad("id must be a Meta campaign id");
        const status = b.status === undefined || b.status === null || b.status === "" ? null : oneOf(b.status, "status", ["ACTIVE", "PAUSED"] as const);
        const budget = num(b.daily_budget, "daily_budget", { min: 100, max: 1000000 });
        if (!status && budget === null) throw bad("Send status or daily_budget");
        const { token, act: account } = metaAds(await loadSettings());
        const cur = await graph(token, id, { fields: "id,name,status,daily_budget,lifetime_budget,account_id" });
        if (cur.account_id && `act_${cur.account_id}` !== account) throw bad("That campaign belongs to another ad account");
        if (budget !== null && !cur.daily_budget) throw bad("This campaign has no campaign-level daily budget (it uses ad set or lifetime budgets). Change it in Meta Ads Manager.");
        const form: Record<string, string> = {};
        if (status) form.status = status;
        if (budget !== null) form.daily_budget = String(toPaise(budget)); // Meta wants minor units (paise)
        await graph(token, id, {}, { form });
        const before = { status: cur.status, daily_budget: minorToRupees(cur.daily_budget) };
        const after = { status: status || cur.status, daily_budget: budget !== null ? round2(budget) : minorToRupees(cur.daily_budget) };
        await audit("meta_campaign_update", { id, name: cur.name, before, after });
        return out({ ok: true, campaign: { id, name: cur.name, ...after }, before });
      }
      case "meta_pages": {
        const st = await loadSettings();
        const m = st.meta;
        if (!m.token || (!m.page_id && !m.ig_user_id)) throw notConnected("Facebook page / Instagram");
        let facebook: Any = null, instagram: Any = null, igId = m.ig_user_id || "";
        if (m.page_id) {
          try {
            const p = await graph(m.token, m.page_id, { fields: "id,name,fan_count,followers_count,link,picture{url},instagram_business_account,access_token" });
            if (!igId && p.instagram_business_account?.id) igId = p.instagram_business_account.id;
            let posts: Any[] = [];
            try {
              const pj = await graph(p.access_token || m.token, `${m.page_id}/posts`, {
                fields: "id,message,created_time,permalink_url,full_picture,likes.summary(true).limit(0),comments.summary(true).limit(0),shares", limit: "10",
              });
              posts = (pj.data || []).map((x: Any) => ({
                id: x.id, message: s(x.message, 500), created_time: x.created_time, url: x.permalink_url || null, picture: x.full_picture || null,
                likes: x.likes?.summary?.total_count || 0, comments: x.comments?.summary?.total_count || 0, shares: x.shares?.count || 0,
              }));
            } catch (_e) { /* posts need page permissions; keep page stats */ }
            facebook = { id: p.id, name: p.name, followers: Number(p.followers_count ?? p.fan_count) || 0, likes: Number(p.fan_count) || 0, link: p.link || null, picture: p.picture?.data?.url || null, posts };
          } catch (e) { facebook = { error: (e as AppErr).detail || (e as Error).message }; }
        }
        if (igId) {
          try {
            const [u, media] = await Promise.all([
              graph(m.token, igId, { fields: "id,username,name,followers_count,follows_count,media_count,profile_picture_url" }),
              graph(m.token, `${igId}/media`, { fields: "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count", limit: "10" }),
            ]);
            instagram = {
              id: u.id, username: u.username, name: u.name || "", followers: Number(u.followers_count) || 0, follows: Number(u.follows_count) || 0,
              media_count: Number(u.media_count) || 0, picture: u.profile_picture_url || null,
              posts: (media.data || []).map((x: Any) => ({
                id: x.id, caption: s(x.caption, 500), type: x.media_type, image: x.thumbnail_url || x.media_url || null, url: x.permalink || null,
                timestamp: x.timestamp, likes: Number(x.like_count) || 0, comments: Number(x.comments_count) || 0,
              })),
            };
          } catch (e) { instagram = { error: (e as AppErr).detail || (e as Error).message }; }
        }
        if ((!facebook || facebook.error) && (!instagram || instagram.error)) {
          throw new AppErr("provider_error", 502, facebook?.error || instagram?.error || "Meta: no page data");
        }
        return out({ facebook, instagram });
      }

      /* ---------- YouTube ---------- */
      case "yt_overview": {
        const y = (await loadSettings()).youtube;
        if (!y.api_key || !y.channel_id) throw notConnected("YouTube");
        const ch = await ytChannel(y);
        const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
        let videos: Any[] = [];
        if (uploads) {
          const pl = await http(`${YT}/playlistItems?${new URLSearchParams({ part: "contentDetails", playlistId: uploads, maxResults: "10", key: y.api_key })}`, {}, "YouTube");
          const ids = (pl.items || []).map((i: Any) => i.contentDetails?.videoId).filter(Boolean);
          if (ids.length) {
            const vj = await http(`${YT}/videos?${new URLSearchParams({ part: "snippet,statistics,contentDetails", id: ids.join(","), key: y.api_key })}`, {}, "YouTube");
            videos = (vj.items || []).map((v: Any) => ({
              id: v.id, title: v.snippet?.title || "", published_at: v.snippet?.publishedAt || null,
              thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url || null,
              views: Number(v.statistics?.viewCount) || 0, likes: Number(v.statistics?.likeCount) || 0, comments: Number(v.statistics?.commentCount) || 0,
              duration: v.contentDetails?.duration || "", url: `https://www.youtube.com/watch?v=${v.id}`,
            }));
          }
        }
        return out({
          channel: {
            id: ch.id, title: ch.snippet?.title || "", thumbnail: ch.snippet?.thumbnails?.medium?.url || ch.snippet?.thumbnails?.default?.url || null,
            subscribers: Number(ch.statistics?.subscriberCount) || 0, hidden_subscribers: !!ch.statistics?.hiddenSubscriberCount,
            views: Number(ch.statistics?.viewCount) || 0, videos: Number(ch.statistics?.videoCount) || 0,
            url: ch.snippet?.customUrl ? `https://www.youtube.com/${ch.snippet.customUrl}` : `https://www.youtube.com/channel/${ch.id}`,
          },
          videos,
        });
      }

      /* ---------- Google Ads ---------- */
      case "gads_overview": {
        const rng = range(b.range);
        const g = (await loadSettings()).google_ads;
        if (!gadsReady(g)) throw notConnected("Google Ads");
        const query = `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros, ` +
          `customer.currency_code, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions ` +
          `FROM campaign WHERE segments.date DURING ${GADS_DURING[rng]} AND campaign.status != 'REMOVED' ORDER BY metrics.cost_micros DESC`;
        const r = await gadsCall(g, "googleAds:searchStream", { query });
        const results = (Array.isArray(r) ? r : [r]).flatMap((x: Any) => x?.results || []);
        let currency = "INR";
        const items = results.map((x: Any) => {
          const mt = x.metrics || {};
          if (x.customer?.currencyCode) currency = x.customer.currencyCode;
          const cost = round2((Number(mt.costMicros) || 0) / 1e6), imp = Number(mt.impressions) || 0, clicks = Number(mt.clicks) || 0;
          return {
            id: String(x.campaign?.id ?? ""), name: x.campaign?.name || "", status: x.campaign?.status || "", type: x.campaign?.advertisingChannelType || "",
            daily_budget: x.campaignBudget?.amountMicros ? round2(Number(x.campaignBudget.amountMicros) / 1e6) : null,
            cost, impressions: imp, clicks, ctr: imp ? round2((clicks / imp) * 100) : 0, cpc: clicks ? round2(cost / clicks) : 0,
            conversions: round2(Number(mt.conversions) || 0),
          };
        });
        const cost = round2(items.reduce((t, i) => t + i.cost, 0)), imp = items.reduce((t, i) => t + i.impressions, 0), clicks = items.reduce((t, i) => t + i.clicks, 0);
        return out({
          range: rng, currency,
          totals: { cost, impressions: imp, clicks, ctr: imp ? round2((clicks / imp) * 100) : 0, cpc: clicks ? round2(cost / clicks) : 0, conversions: round2(items.reduce((t, i) => t + i.conversions, 0)) },
          items,
        });
      }
      case "gads_campaign_update": {
        const id = str(b.id, "id", { required: true, max: 30 });
        if (!/^\d{3,25}$/.test(id)) throw bad("id must be a Google Ads campaign id");
        const raw = b.status === "ACTIVE" ? "ENABLED" : b.status;
        const status = oneOf(raw, "status", ["ENABLED", "PAUSED"] as const);
        const g = (await loadSettings()).google_ads;
        if (!gadsReady(g)) throw notConnected("Google Ads");
        await gadsCall(g, "campaigns:mutate", { operations: [{ update: { resourceName: `customers/${g.customer_id}/campaigns/${id}`, status }, updateMask: "status" }] });
        await audit("gads_campaign_update", { id, status });
        return out({ ok: true, campaign: { id, status } });
      }

      /* ---------- WhatsApp ---------- */
      case "wa_conversations": {
        const st = await loadSettings();
        const msgs = await fetchAll(() => db().from("wa_messages").select("id,wa_id,name,direction,body,type,status,created_at").order("created_at", { ascending: false }), 5000);
        const conv = new Map<string, Any>();
        for (const m of msgs) { // newest first
          let c = conv.get(m.wa_id);
          if (!c) {
            c = { wa_id: m.wa_id, name: "", last_body: m.body || "", last_type: m.type || "text", last_direction: m.direction, last_status: m.status, last_at: m.created_at, unread: 0, last_in_at: null };
            conv.set(m.wa_id, c);
          }
          if (m.direction === "in") {
            if (!c.name && m.name) c.name = m.name;
            if (!c.last_in_at) c.last_in_at = m.created_at;
            if (m.status === "unread") c.unread++;
          }
        }
        const now = Date.now();
        const items = [...conv.values()].map((c) => ({ ...c, window_open: !!c.last_in_at && now - new Date(c.last_in_at).getTime() < 24 * 3600000 }));
        return out({ items, connected: !!(st.whatsapp.token && st.whatsapp.phone_number_id), unread: items.reduce((t, c) => t + c.unread, 0) });
      }
      case "wa_thread": {
        const wa = waId(b.wa_id);
        const { data } = await run(db().from("wa_messages").select("*").eq("wa_id", wa).order("created_at", { ascending: false }).limit(500));
        const items = (data || []).slice().reverse();
        await run(db().from("wa_messages").update({ status: "read" }).eq("wa_id", wa).eq("direction", "in").eq("status", "unread"));
        for (const m of items) if (m.direction === "in" && m.status === "unread") m.status = "read";
        const lastIn = [...items].reverse().find((m) => m.direction === "in");
        const name = [...items].reverse().find((m) => m.direction === "in" && m.name)?.name || "";
        return out({ wa_id: wa, name, items, last_in_at: lastIn?.created_at || null, window_open: !!lastIn && Date.now() - new Date(lastIn.created_at).getTime() < 24 * 3600000 });
      }
      case "wa_send": {
        const wa = waId(b.wa_id);
        const text = typeof b.text === "string" ? b.text.trim() : "";
        if (!text) throw bad("text is required");
        if (text.length > 4096) throw bad("text is too long (max 4096 characters)");
        const w = waConf(await loadSettings());
        let j: Any;
        try {
          j = await graph(w.token, `${w.phone_number_id}/messages`, {}, { json: { messaging_product: "whatsapp", recipient_type: "individual", to: wa, type: "text", text: { preview_url: false, body: text } } });
        } catch (e) {
          if (e instanceof AppErr && e.code === "provider_error" && (e.extra.provider_code === 131047 || /24 hours|re-engagement/i.test(e.detail || ""))) {
            throw new AppErr("provider_error", 502, "This chat is outside WhatsApp's 24-hour window (the customer has not messaged in the last 24 hours). WhatsApp only allows an approved template message now. " + (e.detail || ""), { window_closed: true });
          }
          throw e;
        }
        const wamid = j.messages?.[0]?.id || null;
        const { data } = await run(db().from("wa_messages").insert({ wa_id: wa, direction: "out", body: text, type: "text", status: "sent", wamid }).select("*").single());
        await audit("wa_send", { wa_id: wa, chars: text.length, wamid });
        return out({ ok: true, message: data });
      }

      /* ---------- AI studio ---------- */
      case "ai_credits": {
        const credits = await creditBalance();
        const { data } = await run(db().from("ai_credits_log").select("*").order("id", { ascending: false }).limit(50));
        return out({ credits, costs: AI_COST, log: data || [] });
      }
      case "ai_credits_add": {
        const amount = num(b.amount, "amount", { required: true, int: true, min: 1, max: 100000 })!;
        const note = str(b.note, "note", { max: 200 });
        const credits = await addCredits(amount, note ? `Added: ${note}` : "Added");
        await audit("ai_credits_add", { amount, note });
        return out({ ok: true, credits });
      }
      case "ai_generate": {
        const kind = oneOf(b.kind, "kind", ["lesson", "quiz", "video_script", "post"] as const);
        const topic = str(b.topic, "topic", { required: true, max: 300 });
        if (topic.length < 3) throw bad("topic is too short");
        const level = str(b.level, "level", { max: 40 }) || "beginner";
        const language = str(b.language, "language", { max: 30 }) || "English";
        const platform = kind === "post" ? (str(b.platform, "platform", { max: 30 }) || "Instagram") : "";
        if (!env("GEMINI_API_KEY")) throw new AppErr("ai_not_ready", 503, "The AI key is not set on the server");
        const cost = AI_COST[kind];
        let bal = await creditBalance();
        if (bal < cost) throw new AppErr("no_credits", 402, `Needs ${cost} credits, you have ${bal}`, { credits: bal, cost });
        await run(db().from("ai_credits_log").insert({ delta: -cost, reason: `ai_generate:${kind}` }));
        bal = await creditBalance();
        if (bal < 0) { // another request spent the credits at the same moment
          const now = await addCredits(cost, "Refund: not enough credits");
          throw new AppErr("no_credits", 402, `Needs ${cost} credits, you have ${now}`, { credits: now, cost });
        }
        try {
          const prompt = `Create a ${kind.replace("_", " ")} about: "${topic}".
Student level: ${level}. Write it in ${language}${language.toLowerCase() === "english" ? "" : " (keep technical terms in English where usual)"}.${platform ? `\nPlatform: ${platform}.` : ""}
Return JSON exactly in this shape: ${AI_SHAPES[kind]}`;
          let result: Any = null;
          for (let i = 0; i < 2 && !result; i++) {
            const txt = await gemini(prompt, AI_SYSTEM);
            let parsed: Any;
            try { parsed = JSON.parse(txt.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { if (i === 1) throw new Error("AI returned invalid JSON"); continue; }
            const norm = normalizeAi(kind, parsed, platform);
            if (BANNED.test(JSON.stringify(norm)) && i === 0) continue; // one retry if it mentions what it must not
            result = norm;
          }
          if (!result) throw new Error("AI returned no usable content");
          const { data } = await run(db().from("ai_content").insert({ kind, prompt: s(`${topic} | level: ${level} | language: ${language}${platform ? " | " + platform : ""}`, 600), result, status: "draft", credits: cost }).select("*").single());
          await db().from("settings").upsert({ key: "ai", value: { credits: bal }, updated_at: new Date().toISOString() }, { onConflict: "key" });
          await audit("ai_generate", { id: data.id, kind, topic: s(topic, 120), credits: cost });
          return out({ item: data, credits: bal });
        } catch (e) {
          const now = await addCredits(cost, `Refund: ${kind} generation failed`);
          if (e instanceof AppErr && e.code === "ai_not_ready") throw new AppErr("ai_not_ready", 503, e.detail, { credits: now, refunded: cost });
          throw new AppErr("provider_error", 502, `AI could not create this right now. Your ${cost} credits were refunded. (${s((e as AppErr).detail || (e as Error).message, 200)})`, { credits: now, refunded: cost });
        }
      }
      case "ai_list": {
        const kind = b.kind ? oneOf(b.kind, "kind", ["lesson", "quiz", "video_script", "post"] as const) : null;
        const status = b.status ? oneOf(b.status, "status", ["draft", "published"] as const) : null;
        let q = db().from("ai_content").select("*");
        if (kind) q = q.eq("kind", kind);
        if (status) q = q.eq("status", status);
        const { data } = await run(q.order("created_at", { ascending: false }).limit(100));
        return out({ items: data || [] });
      }
      case "ai_update": {
        const id = uuid(b.id);
        const patch: Any = {};
        if (b.result !== undefined) {
          if (!b.result || typeof b.result !== "object" || Array.isArray(b.result)) throw bad("result must be an object");
          if (JSON.stringify(b.result).length > 100000) throw bad("result is too large");
          patch.result = b.result;
        }
        if (b.status !== undefined) patch.status = oneOf(b.status, "status", ["draft", "published"] as const);
        if (!Object.keys(patch).length) throw bad("Send result or status");
        const { data } = await run(db().from("ai_content").update(patch).eq("id", id).select("*"));
        if (!data?.length) throw new AppErr("bad_input", 404, "Item not found");
        await audit("ai_update", { id, fields: Object.keys(patch), status: patch.status });
        return out({ item: data[0] });
      }
      case "ai_delete": {
        const id = uuid(b.id);
        const { data } = await run(db().from("ai_content").delete().eq("id", id).select("id,kind"));
        if (!data?.length) throw new AppErr("bad_input", 404, "Item not found");
        await audit("ai_delete", { id, kind: data[0].kind });
        return out({ ok: true });
      }

      case "audit_list": {
        const { data } = await run(db().from("audit_log").select("*").order("id", { ascending: false }).limit(200));
        return out({ items: data || [] });
      }
    }
    return out({ error: "bad_input", detail: "unknown_action" }, 400);
  } catch (e) {
    if (e instanceof AppErr) {
      if (e.status >= 500) console.error(act, e.code, e.detail);
      return out({ error: e.code, ...(e.detail ? { detail: e.detail } : {}), ...e.extra }, e.status);
    }
    const m = String((e as Error)?.message || e);
    console.error(act, m);
    return out({ error: "server_error", detail: m.slice(0, 300) }, 500);
  }
}

async function ytChannel(y: Any) {
  const p: Record<string, string> = { part: "snippet,statistics,contentDetails", key: y.api_key };
  if (String(y.channel_id).startsWith("@")) p.forHandle = y.channel_id; else p.id = y.channel_id;
  const j = await http(`${YT}/channels?${new URLSearchParams(p)}`, {}, "YouTube");
  const ch = j.items?.[0];
  if (!ch) throw new AppErr("provider_error", 502, "YouTube: channel not found. Check the channel ID in Settings.");
  return ch;
}

Deno.serve(handle);
