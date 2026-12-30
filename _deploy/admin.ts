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
const GRAPH_VER_DEFAULT = "v26.0"; // settings.meta.api_version / settings.whatsapp.api_version override it
const graphVer = (x: { api_version?: string } | undefined) => (x?.api_version && /^v\d{2}\.\d$/.test(x.api_version) ? x.api_version : GRAPH_VER_DEFAULT);
const YT = "https://www.googleapis.com/youtube/v3";
const SCHOOL_NAME = "Auxilium School of Interior Design";
const AI_COST: Record<string, number> = { lesson: 5, quiz: 3, video_script: 5, post: 1, ad_copy: 2, poster: 5 };
const MEDIA_COST: Record<string, number> = { image: 4, video: 20, voice: 3 };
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
type FieldDef = { secret?: boolean; type?: "bool" | "num" | "int"; max?: number; min?: number; norm?: (v: string) => string };
const graphVerNorm = (v: string) => { if (v && !/^v\d{2}\.\d$/.test(v)) throw bad("api_version must look like v26.0"); return v; };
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
    api_version: { max: 6, norm: graphVerNorm }, pixel_id: { max: 40, norm: digits("pixel_id") },
    lead_form_id: { max: 40, norm: digits("lead_form_id") },
  },
  youtube: {
    api_key: { secret: true, max: 200 },
    channel_id: { max: 100, norm: (v) => { if (v && !/^(UC[\w-]{20,24}|@[\w.\-]{3,100})$/.test(v)) throw bad("channel_id must look like UCxxxxxxxx or @handle"); return v; } },
    // for uploads (OAuth with the youtube.upload scope); client id/secret fall back to the Google Ads ones
    oauth_refresh_token: { secret: true, max: 1000 }, client_secret: { secret: true, max: 200 }, client_id: { max: 200 },
  },
  google_ads: {
    developer_token: { secret: true, max: 200 }, oauth_refresh_token: { secret: true, max: 1000 }, client_secret: { secret: true, max: 200 },
    client_id: { max: 200 }, customer_id: { max: 20, norm: (v) => digits("customer_id", 10, 10)(v.replace(/-/g, "")) },
    login_customer_id: { max: 20, norm: (v) => digits("login_customer_id", 10, 10)(v.replace(/-/g, "")) },
    api_version: { max: 5, norm: (v) => { if (v && !/^v\d{2}$/.test(v)) throw bad("api_version must look like v26"); return v; } },
    demand_gen_api: { type: "bool" },
    demand_gen_bidding: { max: 30, norm: (v) => { if (v && !["maximize_conversions", "maximize_clicks"].includes(v)) throw bad("demand_gen_bidding must be maximize_conversions or maximize_clicks"); return v; } },
  },
  whatsapp: {
    token: { secret: true, max: 1000 }, verify_token: { secret: true, max: 200 }, app_secret: { secret: true, max: 200 },
    phone_number_id: { max: 40, norm: digits("phone_number_id") }, waba_id: { max: 40, norm: digits("waba_id") },
    api_version: { max: 6, norm: graphVerNorm },
  },
  storage: { max_mb: { type: "int", min: 1, max: 5000 } },
};
const BUSINESS_DEFAULT = {
  name: SCHOOL_NAME, gstin: "", address: "", state: "", state_code: "", hsn_sac: "999293", invoice_prefix: "AUX/26-27/",
  gst_registered: true, phone: "", email: "", website: "", pan: "",
};

/** merge `value` into `next` using the field rules; secrets are write-only (empty or masked keeps the old one, null clears) */
function applyFields(defs: Record<string, FieldDef>, next: Any, value: Any, changed: string[], ignored: string[], prefix = ""): Any {
  for (const [f, raw] of Object.entries(value)) {
    const def = defs[f];
    const name = prefix + f;
    if (!def) { ignored.push(name); continue; }
    if (def.secret) {
      if (raw === undefined || raw === "" || (typeof raw === "string" && raw.startsWith("••"))) continue; // keep old secret
      if (raw === null) { if (next[f]) { delete next[f]; changed.push(name); } continue; }
      const v = str(raw, name, { max: def.max });
      if (/\s/.test(v)) throw bad(`${name} must not contain spaces`);
      next[f] = v; changed.push(name);
      continue;
    }
    if (raw === undefined) continue;
    if (def.type === "bool") {
      if (typeof raw !== "boolean") throw bad(`${name} must be true or false`);
      next[f] = raw;
    } else if (def.type === "num") {
      if (raw === null || raw === "") { delete next[f]; changed.push(name); continue; }
      const n = num(raw, name)!;
      if (![0, 5, 12, 18, 28].includes(n)) throw bad(`${name} must be 0, 5, 12, 18 or 28`);
      next[f] = n;
    } else if (def.type === "int") {
      if (raw === null || raw === "") { delete next[f]; changed.push(name); continue; }
      next[f] = num(raw, name, { int: true, min: def.min, max: def.max })!;
    } else {
      const v = raw === null ? "" : str(raw, name, { max: def.max });
      next[f] = def.norm ? def.norm(v) : v;
    }
    changed.push(name);
  }
  return next;
}

async function loadSettings(): Promise<Record<string, Any>> {
  const { data } = await run(db().from("settings").select("key,value"));
  const m: Record<string, Any> = {};
  for (const r of data || []) m[r.key] = r.value && typeof r.value === "object" ? r.value : {};
  m.business = { ...BUSINESS_DEFAULT, ...(m.business || {}) };
  for (const k of ["meta", "youtube", "google_ads", "whatsapp", "ai", "ai_providers", "storage"]) m[k] = m[k] || {};
  return m;
}
const mask = (v: unknown) => { const t = String(v || ""); return !t ? "" : t.length < 10 ? "••••" : "••••" + t.slice(-4); };
const webhookUrl = () => (env("SUPABASE_URL") ? `${env("SUPABASE_URL").replace(/\/$/, "")}/functions/v1/admin?wa=1` : "");
function integrationStatus(st: Record<string, Any>) {
  const m = st.meta, y = st.youtube, g = st.google_ads, w = st.whatsapp;
  return {
    meta: {
      connected: !!m.token, ads_ready: !!(m.token && m.ad_account_id), pages_ready: !!(m.token && (m.page_id || m.ig_user_id)),
      create_ready: !!(m.token && m.ad_account_id && m.page_id),
      token_hint: mask(m.token), ad_account_id: m.ad_account_id || "", page_id: m.page_id || "", ig_user_id: m.ig_user_id || "",
      api_version: graphVer(m), pixel_id: m.pixel_id || "", lead_form_id: m.lead_form_id || "",
    },
    youtube: {
      connected: !!(y.api_key && y.channel_id), api_key_hint: mask(y.api_key), channel_id: y.channel_id || "",
      upload_ready: !!ytOauthConf(st), oauth_refresh_token_hint: mask(y.oauth_refresh_token), client_id: y.client_id || "",
      client_secret_hint: mask(y.client_secret),
    },
    google_ads: {
      connected: gadsReady(g), developer_token_hint: mask(g.developer_token), oauth_refresh_token_hint: mask(g.oauth_refresh_token),
      client_secret_hint: mask(g.client_secret), client_id: g.client_id || "", customer_id: g.customer_id || "",
      login_customer_id: g.login_customer_id || "", api_version: g.api_version || gadsVersion(g),
      demand_gen_api: g.demand_gen_api !== false, demand_gen_bidding: g.demand_gen_bidding || "maximize_conversions",
    },
    whatsapp: {
      connected: !!(w.token && w.phone_number_id), token_hint: mask(w.token), phone_number_id: w.phone_number_id || "",
      waba_id: w.waba_id || "", verify_token_set: !!w.verify_token, verify_token_hint: mask(w.verify_token),
      app_secret_set: !!w.app_secret, webhook_url: webhookUrl(), api_version: graphVer(w),
    },
  };
}
async function settingsView(st?: Record<string, Any>) {
  st = st || await loadSettings();
  const biz = st.business;
  return {
    business: { ...biz, gst_rate: gstRate(biz), place_of_supply: placeOfSupply(bizStateCode(biz)) },
    integrations: integrationStatus(st), credits: await creditBalance(), webhook_url: webhookUrl(),
    ai_providers: aiProvidersView(st), storage: { max_mb: storageMaxMb(st) },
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
async function graph(token: string, path: string, params: Record<string, string> = {}, opts: { method?: string; form?: Record<string, string>; json?: unknown; timeout?: number; ver?: string } = {}) {
  const u = new URL(`https://graph.facebook.com/${opts.ver || GRAPH_VER_DEFAULT}/${path}`);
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
  return { token: m.token as string, act: `act_${m.ad_account_id}`, ver: graphVer(m) };
}
async function metaOverview(st: Record<string, Any>, rng: string, timeout?: number) {
  const { token, act, ver } = metaAds(st);
  const [acc, ins] = await Promise.all([
    graph(token, act, { fields: "name,currency,account_status" }, { timeout, ver }),
    graph(token, `${act}/insights`, { fields: INSIGHT_FIELDS, date_preset: META_PRESET[rng], level: "account" }, { timeout, ver }),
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
const ADV_LANGS = ["English", "Tamil", "Hindi", "Telugu", "Malayalam", "Kannada", "Marathi"] as const;
const ADV_STYLE = (l: string) => l === "English"
  ? "Use simple, friendly spoken Indian English, like a real person talking to a friend. No jargon, no hype words."
  : `Write in casual everyday spoken ${l}, written in ${l} script — the way normal people talk at home, not formal or literary ${l}. Common English words people say anyway (interior design, course, online, phone, 3D) stay in English.`;
const ADV_VOICE = (l: string) => `Read this aloud in ${l === "English" ? "Indian English" : l} as a warm, natural, friendly person talking to a friend — conversational, lively everyday pace, not formal, not robotic:`;

/* ======================================================================================
   v2 — Ad Studio, media library, multi-provider AI (see /home/claude/admin/SPEC2.md, API_V2.md)
   Every provider endpoint, model id and API version lives in settings with a default below, so a
   wrong path or a retired model can be fixed in Settings without a code change.
   ====================================================================================== */

/* ---------- small helpers ---------- */
function b64encode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64: string): Uint8Array {
  const bin = atob(String(b64).replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const MB = 1024 * 1024;
const ymNow = () => { const p = istParts(new Date()); return `${p.y}-${pad2(p.m)}`; };
function httpsUrl(v: unknown, field: string, required = false): string {
  const t = str(v, field, { max: 1000, required });
  if (!t) return "";
  let u: URL;
  try { u = new URL(t); } catch { throw bad(`${field} must be a web address starting with https://`); }
  if (u.protocol !== "https:" || !u.hostname.includes(".")) throw bad(`${field} must be a web address starting with https://`);
  return u.toString();
}
function strList(v: unknown, field: string, o: { min?: number; max: number; len: number }): string[] {
  if (v === undefined || v === null) v = [];
  if (!Array.isArray(v)) throw bad(`${field} must be a list`);
  const list = v.map((x, i) => str(x, `${field}[${i + 1}]`, { max: o.len })).filter(Boolean);
  if (list.length < (o.min || 0)) throw bad(`${field} needs at least ${o.min}`);
  if (list.length > o.max) throw bad(`${field} can have at most ${o.max}`);
  return list;
}
/** generic error text for the AI / video providers (each has its own JSON error shape) */
function anyProviderMsg(j: Any, status: number): string {
  if (j?.error) return providerMsg(j, status);
  const d = j?.detail;
  if (typeof d === "string") return s(d, 400);
  if (d && typeof d === "object" && !Array.isArray(d)) return s(d.message || d.status || JSON.stringify(d), 400);
  if (Array.isArray(d) && d[0]) return s(d[0].msg || d[0].message || JSON.stringify(d[0]), 400);
  if (Array.isArray(j?.errors) && j.errors[0]) return s(typeof j.errors[0] === "string" ? j.errors[0] : j.errors[0].message || JSON.stringify(j.errors[0]), 400);
  if (typeof j?.message === "string") return s(j.message, 400);
  if (typeof j?.failure === "string") return s(j.failure, 400);
  return `HTTP ${status}` + (j?.raw ? ` ${s(j.raw, 200)}` : "");
}
/** fetch that returns the Response when OK (any body type) and throws provider_error otherwise */
async function fetchOk(url: string, init: RequestInit & { timeout?: number }, provider: string, okStatus: number[] = []): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeout || 60000) });
  } catch (e) {
    const n = (e as Error)?.name;
    throw new AppErr("provider_error", 502, `${provider} did not respond (${n === "TimeoutError" || n === "AbortError" ? "timed out" : (e as Error).message})`);
  }
  if (r.ok || okStatus.includes(r.status)) return r;
  const txt = await r.text().catch(() => "");
  let j: Any;
  try { j = txt ? JSON.parse(txt) : {}; } catch { j = { raw: txt }; }
  const errObj = Array.isArray(j) ? j.find((x) => x?.error)?.error : j?.error;
  throw new AppErr("provider_error", 502, `${provider}: ${anyProviderMsg(j, r.status)}`, {
    provider_code: typeof errObj === "object" ? errObj?.code ?? null : errObj ?? null, http_status: r.status,
  });
}
async function jsonOk(url: string, init: RequestInit & { timeout?: number }, provider: string): Promise<Any> {
  const r = await fetchOk(url, init, provider);
  const txt = await r.text();
  try { return txt ? JSON.parse(txt) : {}; } catch { throw new AppErr("provider_error", 502, `${provider}: answer was not JSON`); }
}
/** download a file a provider made (size-limited) */
async function downloadBytes(url: string, provider: string, maxBytes: number, headers: Record<string, string> = {}): Promise<{ bytes: Uint8Array; mime: string }> {
  if (url.startsWith("data:")) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url);
    if (!m) throw new AppErr("provider_error", 502, `${provider}: bad data URL`);
    const bytes = m[2] ? b64decode(m[3]) : new TextEncoder().encode(decodeURIComponent(m[3]));
    if (bytes.length > maxBytes) throw tooLarge(bytes.length, maxBytes);
    return { bytes, mime: m[1] || "application/octet-stream" };
  }
  if (!/^https:\/\//.test(url)) throw new AppErr("provider_error", 502, `${provider}: result link is not https`);
  const r = await fetchOk(url, { headers, timeout: 120000 }, provider + " download");
  const len = Number(r.headers.get("content-length") || 0);
  if (len && len > maxBytes) { await r.body?.cancel(); throw tooLarge(len, maxBytes); }
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > maxBytes) throw tooLarge(bytes.length, maxBytes);
  return { bytes, mime: (r.headers.get("content-type") || "application/octet-stream").split(";")[0].trim() };
}

/* ---------- storage: bucket `media` ---------- */
const MEDIA_BUCKET = "media";
const MEDIA_TYPES: Record<string, { exts: Record<string, string>; max_mb: number }> = {
  image: { exts: { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" }, max_mb: 30 },
  video: { exts: { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" }, max_mb: 1024 },
  audio: { exts: { mp3: "audio/mpeg", wav: "audio/wav" }, max_mb: 50 },
};
const storageMaxMb = (st: Record<string, Any>) => {
  const n = Number(st.storage?.max_mb);
  return Number.isInteger(n) && n > 0 ? n : 50;
};
function tooLarge(bytes: number, limit: number, why = "") {
  const mb = (n: number) => Math.round((n / MB) * 10) / 10;
  return new AppErr("file_too_large", 413, `This file is ${mb(bytes)} MB. The limit is ${mb(limit)} MB${why ? " (" + why + ")" : ""}.`, { limit_mb: mb(limit), bytes });
}
/** limit for one file of a kind: the smaller of the kind limit and the storage plan limit */
function sizeLimit(st: Record<string, Any>, kind: string): { bytes: number; why: string } {
  const plan = storageMaxMb(st), k = MEDIA_TYPES[kind].max_mb;
  return plan < k ? { bytes: plan * MB, why: `storage plan limit is ${plan} MB per file — Supabase free plan allows 50 MB` } : { bytes: k * MB, why: `${kind} files up to ${k} MB` };
}
const sto = () => db().storage.from(MEDIA_BUCKET);
async function signedUrl(path: string, expires = 3600): Promise<string | null> {
  const { data, error } = await sto().createSignedUrl(path, expires);
  if (error) console.error("sign", path, error.message);
  return data?.signedUrl || null;
}
async function withUrls(rows: Any[], expires = 3600): Promise<Any[]> {
  const paths = [...new Set(rows.flatMap((r) => [r.path, r.thumb_path]).filter(Boolean))] as string[];
  const map: Record<string, string> = {};
  if (paths.length) {
    const { data, error } = await sto().createSignedUrls(paths, expires);
    if (error) console.error("signUrls", error.message);
    for (const x of data || []) if (x?.path && x.signedUrl) map[x.path] = x.signedUrl;
  }
  return rows.map((r) => ({ ...r, url: map[r.path] || null, thumb_url: r.thumb_path ? map[r.thumb_path] || null : null }));
}
async function objectInfo(path: string): Promise<{ exists: boolean; size: number | null; mime: string | null }> {
  const i = path.lastIndexOf("/");
  const folder = path.slice(0, i), name = path.slice(i + 1);
  const { data, error } = await sto().list(folder, { search: name, limit: 10 });
  if (error) throw new AppErr("server_error", 500, "Storage: " + error.message);
  const o = (data || []).find((x: Any) => x?.name === name);
  if (!o) return { exists: false, size: null, mime: null };
  const size = Number(o.metadata?.size);
  return { exists: true, size: Number.isFinite(size) && size >= 0 && o.metadata?.size !== undefined ? size : null, mime: o.metadata?.mimetype || null };
}
async function removeObjects(paths: string[]) {
  const list = paths.filter(Boolean);
  if (!list.length) return;
  const { error } = await sto().remove(list);
  if (error) throw new AppErr("server_error", 500, "Storage: " + error.message);
}
const MEDIA_PATH_RE = /^(image|video|audio)\/(\d{4}-\d{2})\/(ai\/)?[0-9a-f-]{36}\.([a-z0-9]{3,4})$/;
/** save bytes made by an AI provider into the media bucket + media_assets */
async function saveMedia(st: Record<string, Any>, o: { kind: "image" | "video" | "audio"; bytes: Uint8Array; mime: string; source: string; prompt?: string; title?: string; width?: number | null; height?: number | null; duration_sec?: number | null }): Promise<Any> {
  const types = MEDIA_TYPES[o.kind];
  let ext = Object.entries(types.exts).find(([, m]) => m === o.mime)?.[0];
  if (!ext) { // providers sometimes say application/octet-stream
    ext = o.kind === "image" ? (sniffImage(o.bytes) || "png") : o.kind === "video" ? "mp4" : "mp3";
    o.mime = types.exts[ext];
  }
  const lim = sizeLimit(st, o.kind);
  if (o.bytes.length > lim.bytes) throw tooLarge(o.bytes.length, lim.bytes, lim.why);
  const path = `${o.kind}/${ymNow()}/ai/${crypto.randomUUID()}.${ext}`;
  const { error } = await sto().upload(path, o.bytes, { contentType: o.mime, upsert: false });
  if (error) throw new AppErr("server_error", 500, "Storage: " + error.message);
  const r = await db().from("media_assets").insert({
    kind: o.kind, path, mime: o.mime, bytes: o.bytes.length, width: o.width ?? null, height: o.height ?? null,
    duration_sec: o.duration_sec ?? null, source: o.source, prompt: o.prompt ? s(o.prompt, 2000) : null, title: o.title ? s(o.title, 200) : null,
  }).select("*").single();
  if (r.error) {
    await sto().remove([path]).catch(() => {});
    throw new AppErr("server_error", 500, "Database: " + r.error.message);
  }
  return r.data;
}
function sniffImage(b: Uint8Array): string | null {
  if (b[0] === 0x89 && b[1] === 0x50) return "png";
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg";
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return "webp";
  return null;
}
async function getMedia(id: string): Promise<Any> {
  const { data } = await run(db().from("media_assets").select("*").eq("id", id).maybeSingle());
  if (!data) throw new AppErr("bad_input", 404, "Media not found");
  return data;
}
async function mediaBytes(row: Any): Promise<Uint8Array> {
  const { data, error } = await sto().download(row.path);
  if (error || !data) throw new AppErr("server_error", 500, "Storage: " + (error?.message || "could not read the file"));
  return new Uint8Array(await data.arrayBuffer());
}

/* ---------- credits ---------- */
async function spendCredits(cost: number, reason: string): Promise<number> {
  let bal = await creditBalance();
  if (bal < cost) throw new AppErr("no_credits", 402, `Needs ${cost} credits, you have ${bal}`, { credits: bal, cost });
  await run(db().from("ai_credits_log").insert({ delta: -cost, reason }));
  bal = await creditBalance();
  if (bal < 0) { // another request spent the credits at the same moment
    const now = await addCredits(cost, "Refund: not enough credits");
    throw new AppErr("no_credits", 402, `Needs ${cost} credits, you have ${now}`, { credits: now, cost });
  }
  await db().from("settings").upsert({ key: "ai", value: { credits: bal }, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return bal;
}

/* ============================== AI providers ============================== */
type Task = "text" | "image" | "video" | "voice";
const TASK_ORDER: Record<string, string[]> = {
  text: ["gemini", "openai", "cloudflare", "huggingface"],
  image: ["gemini", "openai", "cloudflare", "huggingface", "fal", "stability", "ideogram"],
  video: ["gemini", "runway", "luma", "fal"],
  voice: ["elevenlabs", "gemini"],
};
const modelNorm = (f: string) => (v: string) => { if (v && !/^[A-Za-z0-9@._:\/-]{1,200}$/.test(v)) throw bad(`${f} has characters that are not allowed`); return v; };
const hostNorm = (f: string, hosts: string[]) => (v: string) => {
  if (!v) return v;
  let u: URL;
  try { u = new URL(v); } catch { throw bad(`${f} must be a https:// address`); }
  if (u.protocol !== "https:" || !hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h))) throw bad(`${f} must be a https:// address on ${hosts.join(" or ")}`);
  return u.origin;
};
type ProvDef = { label: string; tasks: Task[]; secret: string; hosts: string[]; defaults: Record<string, string>; fields: Record<string, FieldDef>; key_url: string; help: string; note: string };
function prov(label: string, tasks: Task[], secret: string, hosts: string[], defaults: Record<string, string>, key_url: string, help: string, note: string, extra: Record<string, FieldDef> = {}): ProvDef {
  const fields: Record<string, FieldDef> = { [secret]: { secret: true, max: 500 } };
  for (const k of Object.keys(defaults)) {
    fields[k] = k.endsWith("_url") ? { max: 200, norm: hostNorm(k, hosts) } : { max: 200, norm: modelNorm(k) };
  }
  return { label, tasks, secret, hosts, defaults, fields: { ...fields, ...extra }, key_url, help, note };
}
const AI_PROVIDERS: Record<string, ProvDef> = {
  gemini: prov("Google Gemini", ["text", "image", "video", "voice"], "api_key", ["googleapis.com"], {
    base_url: "https://generativelanguage.googleapis.com", text_model: "gemini-flash-latest", image_model: "gemini-3.1-flash-image",
    video_model: "veo-3.1-fast-generate-preview", tts_model: "gemini-3.1-flash-tts-preview", tts_voice: "Kore",
  }, "https://aistudio.google.com/apikey", "Open aistudio.google.com/apikey, sign in with the school's Google account, press Create API key, copy it here.",
  "Text has a free daily limit. Image (Nano Banana) and Veo video are billed by Google to the key's project; Veo is paid only."),
  openai: prov("OpenAI", ["text", "image"], "api_key", ["openai.com"], {
    base_url: "https://api.openai.com", text_model: "gpt-5-mini", image_model: "gpt-image-1",
  }, "https://platform.openai.com/api-keys", "Open platform.openai.com/api-keys, Create new secret key, copy it here. Add a payment method under Billing.",
  "Paid per use (no free API credits). gpt-image-1 needs a verified organisation."),
  huggingface: prov("Hugging Face", ["text", "image"], "token", ["huggingface.co"], {
    base_url: "https://router.huggingface.co", text_model: "meta-llama/Llama-3.1-8B-Instruct", image_model: "black-forest-labs/FLUX.1-schnell",
  }, "https://huggingface.co/settings/tokens", "Open huggingface.co/settings/tokens, New token, type Fine-grained, tick 'Make calls to Inference Providers', copy it here.",
  "Small monthly free credit for Inference Providers; after that it is paid."),
  cloudflare: prov("Cloudflare Workers AI", ["text", "image"], "api_token", ["cloudflare.com"], {
    base_url: "https://api.cloudflare.com", text_model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", image_model: "@cf/black-forest-labs/flux-1-schnell",
  }, "https://dash.cloudflare.com/profile/api-tokens", "In dash.cloudflare.com copy the Account ID (right side of the account home), then My Profile > API Tokens > Create Token > 'Workers AI' template; paste both here.",
  "Free daily allowance (neurons) on Workers AI; more is billed by Cloudflare. Images are square only.",
  { account_id: { max: 40, norm: (v) => { if (v && !/^[a-f0-9]{32}$/i.test(v)) throw bad("cloudflare.account_id must be the 32-character Account ID"); return v.toLowerCase(); } } }),
  fal: prov("fal.ai", ["image", "video"], "key", ["fal.run", "fal.ai"], {
    base_url: "https://fal.run", queue_url: "https://queue.fal.run", image_model: "fal-ai/flux/schnell", video_model: "fal-ai/ltx-video",
  }, "https://fal.ai/dashboard/keys", "Open fal.ai/dashboard/keys, Add key (scope API), copy the full key here.",
  "Prepaid credits; new accounts sometimes get a small trial credit. Video models are paid per second."),
  stability: prov("Stability AI", ["image"], "api_key", ["stability.ai"], {
    base_url: "https://api.stability.ai", image_model: "core",
  }, "https://platform.stability.ai/account/keys", "Open platform.stability.ai, sign in, Account > API Keys, copy the key here.",
  "New accounts get a few free credits; then credits are bought. image_model is core, ultra or sd3."),
  ideogram: prov("Ideogram", ["image"], "api_key", ["ideogram.ai"], {
    base_url: "https://api.ideogram.ai", image_path: "/v1/ideogram-v3/generate", rendering_speed: "TURBO",
  }, "https://ideogram.ai/manage-api", "Open ideogram.ai/manage-api, accept the API terms, add billing, Create API key, copy it here.",
  "Paid per image (API has no free tier). Best for posters with readable text."),
  runway: prov("Runway", ["video"], "api_key", ["runwayml.com"], {
    base_url: "https://api.dev.runwayml.com", video_model: "gen4_turbo", api_version: "2024-11-06",
  }, "https://dev.runwayml.com/", "Open dev.runwayml.com (Runway API, separate from app.runwayml.com), create an organisation, buy credits, API Keys > Create, copy it here.",
  "Paid credits only. Runway makes video from a start image (pick a poster from the library)."),
  luma: prov("Luma Dream Machine", ["video"], "api_key", ["lumalabs.ai"], {
    base_url: "https://api.lumalabs.ai", video_model: "ray-flash-2",
  }, "https://lumalabs.ai/api/keys", "Open lumalabs.ai/api, sign in, buy API credits, Keys > Create, copy it here.",
  "Paid API credits (separate from the Dream Machine app plan)."),
  elevenlabs: prov("ElevenLabs", ["voice"], "api_key", ["elevenlabs.io"], {
    base_url: "https://api.elevenlabs.io", tts_model: "eleven_multilingual_v2", voice_id: "21m00Tcm4TlvDq8ikWAM",
  }, "https://elevenlabs.io/app/settings/api-keys", "Open elevenlabs.io/app/settings/api-keys, Create API key (allow Text to Speech), copy it here. Pick a voice in Voices and copy its Voice ID.",
  "Free plan has a small monthly character limit and no commercial licence — ads need a paid plan."),
};
for (const p of Object.values(AI_PROVIDERS)) { // values that are not model ids
  if (p.fields.api_version) p.fields.api_version = { max: 20, norm: (v) => { if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad("api_version must look like 2024-11-06"); return v; } };
  if (p.fields.image_path) p.fields.image_path = { max: 120, norm: (v) => { if (v && !/^\/[A-Za-z0-9\/_.-]{1,119}$/.test(v)) throw bad("image_path must start with /"); return v; } };
  if (p.fields.rendering_speed) p.fields.rendering_speed = { max: 10, norm: (v) => { if (v && !["TURBO", "DEFAULT", "QUALITY"].includes(v)) throw bad("rendering_speed must be TURBO, DEFAULT or QUALITY"); return v; } };
  for (const k of ["voice_id", "tts_voice"]) if (p.fields[k]) p.fields[k] = { max: 64, norm: (v) => { if (v && !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw bad(`${k} must be letters and digits`); return v; } };
}
type PConf = Record<string, string> & { _configured?: string };
function aiConf(st: Record<string, Any>, p: string): PConf {
  const def = AI_PROVIDERS[p];
  const saved = (st.ai_providers || {})[p] || {};
  const c: Any = { ...def.defaults };
  for (const [k, v] of Object.entries(saved)) if (v !== "" && v !== null && v !== undefined) c[k] = v;
  if (p === "gemini") {
    if (!saved.api_key && env("GEMINI_API_KEY")) { c.api_key = env("GEMINI_API_KEY"); c._server_key = "1"; }
    if (!saved.text_model && env("GEMINI_MODEL")) c.text_model = env("GEMINI_MODEL");
  }
  return c;
}
const configured = (st: Record<string, Any>, p: string) => {
  const c = aiConf(st, p);
  return !!c[AI_PROVIDERS[p].secret] && (p !== "cloudflare" || !!c.account_id);
};
/** chosen provider first (or the default for the task), then every other configured provider for the task */
function providerChain(st: Record<string, Any>, task: Task, chosen?: unknown): string[] {
  const order = TASK_ORDER[task];
  let first = "";
  if (chosen !== undefined && chosen !== null && chosen !== "") {
    first = oneOf(chosen, "provider", order);
    if (!configured(st, first)) throw new AppErr("not_connected", 400, `${AI_PROVIDERS[first].label} has no key yet. Add it in Settings > AI providers.`);
  } else {
    const d = (st.ai_providers?.defaults || {})[task];
    if (d && order.includes(d) && configured(st, d)) first = d;
  }
  const rest = order.filter((p) => p !== first && configured(st, p));
  const chain = first ? [first, ...rest] : rest;
  if (!chain.length) throw new AppErr("ai_not_ready", 503, `No AI provider for ${task} is set up yet. Add a key in Settings > AI providers.`, { task });
  return chain;
}
const QUOTA_RE = /quota|rate.?limit|too many requests|resource.?exhausted|exceeded|insufficient|not enough credits|out of credits|exhausted balance|billing|payment required/i;
const isQuota = (e: unknown) => e instanceof AppErr && e.code === "provider_error" &&
  ([429, 402].includes(Number(e.extra.http_status)) || QUOTA_RE.test(e.detail || ""));
/** run fn on each provider in the chain; move to the next one only on quota / rate-limit errors */
async function withFallback<T>(chain: string[], fn: (p: string) => Promise<T>): Promise<{ result: T; provider: string; fallback_from: { provider: string; error: string }[] }> {
  const tried: { provider: string; error: string }[] = [];
  for (let i = 0; i < chain.length; i++) {
    try {
      return { result: await fn(chain[i]), provider: chain[i], fallback_from: tried };
    } catch (e) {
      if (isQuota(e) && i < chain.length - 1) { tried.push({ provider: chain[i], error: s((e as AppErr).detail, 300) }); continue; }
      if (tried.length && e instanceof AppErr) e.extra.fallback_from = tried;
      throw e;
    }
  }
  throw new AppErr("ai_not_ready", 503, "No AI provider available");
}
function aiProvidersView(st: Record<string, Any>) {
  const providers: Record<string, Any> = {};
  for (const [p, def] of Object.entries(AI_PROVIDERS)) {
    const saved = (st.ai_providers || {})[p] || {};
    const c = aiConf(st, p);
    const v: Any = {
      label: def.label, tasks: def.tasks, configured: configured(st, p), key_url: def.key_url, help: def.help, note: def.note,
      [`${def.secret}_set`]: !!saved[def.secret], [`${def.secret}_hint`]: mask(saved[def.secret]),
    };
    for (const k of Object.keys(def.fields)) if (k !== def.secret) { v[k] = saved[k] || ""; v[`${k}_default`] = def.defaults[k] ?? ""; }
    if (p === "gemini") { v.uses_server_key = !!c._server_key; v.text_model_default = env("GEMINI_MODEL") || def.defaults.text_model; }
    providers[p] = v;
  }
  const defaults: Record<string, string> = {};
  for (const t of Object.keys(TASK_ORDER)) {
    try { defaults[t] = providerChain(st, t as Task, undefined)[0]; } catch { defaults[t] = ""; }
  }
  return { providers, defaults, saved_defaults: st.ai_providers?.defaults || {}, order: TASK_ORDER, costs: { ...AI_COST, ...MEDIA_COST } };
}

/* ---------- text ---------- */
async function aiText(st: Record<string, Any>, p: string, prompt: string, system: string): Promise<string> {
  const c = aiConf(st, p);
  if (p === "gemini") {
    const j = await http(`${c.base_url}/v1beta/models/${c.text_model}:generateContent`, {
      method: "POST", timeout: 90000,
      headers: { "Content-Type": "application/json", "x-goog-api-key": c.api_key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.6, maxOutputTokens: 8192, responseMimeType: "application/json" },
      }),
    }, "Gemini");
    return (j.candidates?.[0]?.content?.parts || []).map((x: Any) => x.text || "").join("").trim();
  }
  const messages = [{ role: "system", content: system }, { role: "user", content: prompt + "\nReply with the JSON object only." }];
  if (p === "openai" || p === "huggingface") {
    const body: Any = { model: c.text_model, messages };
    if (p === "openai") body.response_format = { type: "json_object" };
    else body.max_tokens = 4096;
    const j = await jsonOk(`${c.base_url}/v1/chat/completions`, {
      method: "POST", timeout: 90000, headers: { "Content-Type": "application/json", Authorization: `Bearer ${c[AI_PROVIDERS[p].secret]}` }, body: JSON.stringify(body),
    }, AI_PROVIDERS[p].label);
    return String(j.choices?.[0]?.message?.content || "").trim();
  }
  if (p === "cloudflare") {
    const j = await jsonOk(`${c.base_url}/client/v4/accounts/${c.account_id}/ai/run/${c.text_model}`, {
      method: "POST", timeout: 90000, headers: { "Content-Type": "application/json", Authorization: `Bearer ${c.api_token}` },
      body: JSON.stringify({ messages, max_tokens: 4096 }),
    }, "Cloudflare");
    const r = j.result?.response;
    return typeof r === "string" ? r.trim() : r ? JSON.stringify(r) : "";
  }
  throw bad(`${p} cannot write text`);
}
/** pull the JSON object out of a model answer (code fences, text around it) */
function parseJsonLoose(txt: string): Any {
  const t = txt.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  try { return JSON.parse(t); } catch { /* try the outermost {...} */ }
  const a = t.indexOf("{"), z = t.lastIndexOf("}");
  if (a >= 0 && z > a) return JSON.parse(t.slice(a, z + 1));
  throw new Error("AI returned invalid JSON");
}

/* ---------- image ---------- */
const ASPECTS = ["1:1", "4:5", "9:16", "16:9"] as const;
const DIMS: Record<string, [number, number]> = { "1:1": [1024, 1024], "4:5": [896, 1120], "9:16": [768, 1344], "16:9": [1344, 768] };
type Img = { bytes: Uint8Array; mime: string; width?: number | null; height?: number | null };
async function aiImage(st: Record<string, Any>, p: string, prompt: string, aspect: string): Promise<Img> {
  const c = aiConf(st, p);
  const maxB = sizeLimit(st, "image").bytes;
  const [w, h] = DIMS[aspect];
  if (p === "gemini") {
    const j = await http(`${c.base_url}/v1beta/models/${c.image_model}:generateContent`, {
      method: "POST", timeout: 120000, headers: { "Content-Type": "application/json", "x-goog-api-key": c.api_key },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["TEXT", "IMAGE"], imageConfig: { aspectRatio: aspect } } }),
    }, "Gemini");
    const part = (j.candidates?.[0]?.content?.parts || []).find((x: Any) => x.inlineData?.data || x.inline_data?.data);
    const d = part?.inlineData || part?.inline_data;
    if (!d) throw new AppErr("provider_error", 502, `Gemini: no image returned${j.candidates?.[0]?.finishReason ? " (" + j.candidates[0].finishReason + ")" : ""}`);
    return { bytes: b64decode(d.data), mime: d.mimeType || d.mime_type || "image/png" };
  }
  if (p === "openai") {
    const size = aspect === "1:1" ? "1024x1024" : aspect === "16:9" ? "1536x1024" : "1024x1536";
    const j = await jsonOk(`${c.base_url}/v1/images/generations`, {
      method: "POST", timeout: 180000, headers: { "Content-Type": "application/json", Authorization: `Bearer ${c.api_key}` },
      body: JSON.stringify({ model: c.image_model, prompt, size, n: 1 }),
    }, "OpenAI");
    const d = j.data?.[0] || {};
    if (d.b64_json) return { bytes: b64decode(d.b64_json), mime: "image/png", width: +size.split("x")[0], height: +size.split("x")[1] };
    if (d.url) return { ...(await downloadBytes(d.url, "OpenAI", maxB)) };
    throw new AppErr("provider_error", 502, "OpenAI: no image returned");
  }
  if (p === "cloudflare") {
    const j = await jsonOk(`${c.base_url}/client/v4/accounts/${c.account_id}/ai/run/${c.image_model}`, {
      method: "POST", timeout: 120000, headers: { "Content-Type": "application/json", Authorization: `Bearer ${c.api_token}` },
      body: JSON.stringify({ prompt, steps: 4 }),
    }, "Cloudflare");
    if (!j.result?.image) throw new AppErr("provider_error", 502, "Cloudflare: no image returned");
    return { bytes: b64decode(j.result.image), mime: "image/jpeg", width: 1024, height: 1024 };
  }
  if (p === "huggingface") {
    const r = await fetchOk(`${c.base_url}/hf-inference/models/${c.image_model}`, {
      method: "POST", timeout: 120000, headers: { "Content-Type": "application/json", Authorization: `Bearer ${c.token}`, Accept: "image/png" },
      body: JSON.stringify({ inputs: prompt, parameters: { width: w, height: h } }),
    }, "Hugging Face");
    const mime = (r.headers.get("content-type") || "").split(";")[0];
    if (!mime.startsWith("image/")) throw new AppErr("provider_error", 502, `Hugging Face: expected an image, got ${mime || "nothing"}`);
    return { bytes: new Uint8Array(await r.arrayBuffer()), mime, width: w, height: h };
  }
  if (p === "fal") {
    const image_size = { "1:1": "square_hd", "4:5": "portrait_4_3", "9:16": "portrait_16_9", "16:9": "landscape_16_9" }[aspect];
    const j = await jsonOk(`${c.base_url}/${c.image_model}`, {
      method: "POST", timeout: 120000, headers: { "Content-Type": "application/json", Authorization: `Key ${c.key}` },
      body: JSON.stringify({ prompt, image_size, num_images: 1, enable_safety_checker: true }),
    }, "fal.ai");
    const im = j.images?.[0];
    if (!im?.url) throw new AppErr("provider_error", 502, "fal.ai: no image returned");
    return { ...(await downloadBytes(im.url, "fal.ai", maxB)), width: im.width ?? null, height: im.height ?? null };
  }
  if (p === "stability") {
    const fd = new FormData();
    fd.set("prompt", prompt); fd.set("aspect_ratio", aspect); fd.set("output_format", "png");
    const j = await jsonOk(`${c.base_url}/v2beta/stable-image/generate/${c.image_model}`, {
      method: "POST", timeout: 120000, headers: { Authorization: `Bearer ${c.api_key}`, Accept: "application/json" }, body: fd,
    }, "Stability AI");
    if (j.finish_reason === "CONTENT_FILTERED") throw new AppErr("provider_error", 502, "Stability AI: the image was blocked by its safety filter. Try a different prompt.");
    if (!j.image) throw new AppErr("provider_error", 502, "Stability AI: no image returned");
    return { bytes: b64decode(j.image), mime: "image/png" };
  }
  if (p === "ideogram") {
    const fd = new FormData();
    fd.set("prompt", prompt); fd.set("aspect_ratio", aspect.replace(":", "x")); fd.set("rendering_speed", c.rendering_speed); fd.set("num_images", "1");
    const j = await jsonOk(`${c.base_url}${c.image_path}`, { method: "POST", timeout: 120000, headers: { "Api-Key": c.api_key }, body: fd }, "Ideogram");
    const im = j.data?.[0];
    if (im && im.is_image_safe === false) throw new AppErr("provider_error", 502, "Ideogram: the image was blocked by its safety filter. Try a different prompt.");
    if (!im?.url) throw new AppErr("provider_error", 502, "Ideogram: no image returned");
    const d = await downloadBytes(im.url, "Ideogram", maxB);
    const res = /^(\d+)x(\d+)$/.exec(im.resolution || "");
    return { ...d, width: res ? +res[1] : null, height: res ? +res[2] : null };
  }
  throw bad(`${p} cannot make images`);
}

/* ---------- voice ---------- */
function wavFromPcm(pcm: Uint8Array, rate: number, channels = 1, bits = 16): Uint8Array {
  const h = new DataView(new ArrayBuffer(44));
  const w = (o: number, t: string) => { for (let i = 0; i < 4; i++) h.setUint8(o + i, t.charCodeAt(i)); };
  w(0, "RIFF"); h.setUint32(4, 36 + pcm.length, true); w(8, "WAVE"); w(12, "fmt "); h.setUint32(16, 16, true); h.setUint16(20, 1, true);
  h.setUint16(22, channels, true); h.setUint32(24, rate, true); h.setUint32(28, rate * channels * bits / 8, true); h.setUint16(32, channels * bits / 8, true);
  h.setUint16(34, bits, true); w(36, "data"); h.setUint32(40, pcm.length, true);
  const out = new Uint8Array(44 + pcm.length);
  out.set(new Uint8Array(h.buffer), 0); out.set(pcm, 44);
  return out;
}
async function aiVoice(st: Record<string, Any>, p: string, text: string, voice?: string): Promise<{ bytes: Uint8Array; mime: string; duration_sec: number | null }> {
  const c = aiConf(st, p);
  if (p === "elevenlabs") {
    const r = await fetchOk(`${c.base_url}/v1/text-to-speech/${encodeURIComponent(voice || c.voice_id)}?output_format=mp3_44100_128`, {
      method: "POST", timeout: 120000, headers: { "Content-Type": "application/json", "xi-api-key": c.api_key, Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: c.tts_model }),
    }, "ElevenLabs");
    return { bytes: new Uint8Array(await r.arrayBuffer()), mime: "audio/mpeg", duration_sec: null };
  }
  if (p === "gemini") {
    const j = await http(`${c.base_url}/v1beta/models/${c.tts_model}:generateContent`, {
      method: "POST", timeout: 120000, headers: { "Content-Type": "application/json", "x-goog-api-key": c.api_key },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || c.tts_voice } } } },
      }),
    }, "Gemini");
    const part = (j.candidates?.[0]?.content?.parts || []).find((x: Any) => x.inlineData?.data || x.inline_data?.data);
    const d = part?.inlineData || part?.inline_data;
    if (!d) throw new AppErr("provider_error", 502, "Gemini: no audio returned");
    const pcm = b64decode(d.data);
    const rate = Number(/rate=(\d+)/.exec(d.mimeType || d.mime_type || "")?.[1]) || 24000;
    return { bytes: wavFromPcm(pcm, rate), mime: "audio/wav", duration_sec: Math.round((pcm.length / 2 / rate) * 10) / 10 };
  }
  throw bad(`${p} cannot make voiceovers`);
}

/* ---------- video (long running: start + poll) ---------- */
type VidIn = { prompt: string; aspect: string; duration: number; image?: { url: string; bytes?: Uint8Array; mime: string } | null };
async function videoStart(st: Record<string, Any>, p: string, v: VidIn): Promise<string> {
  const c = aiConf(st, p);
  if (p === "gemini") {
    const inst: Any = { prompt: v.prompt };
    if (v.image?.bytes) inst.image = { bytesBase64Encoded: b64encode(v.image.bytes), mimeType: v.image.mime };
    const j = await http(`${c.base_url}/v1beta/models/${c.video_model}:predictLongRunning`, {
      method: "POST", timeout: 60000, headers: { "Content-Type": "application/json", "x-goog-api-key": c.api_key },
      body: JSON.stringify({ instances: [inst], parameters: { aspectRatio: v.aspect === "9:16" || v.aspect === "4:5" ? "9:16" : "16:9" } }),
    }, "Gemini Veo");
    if (!j.name) throw new AppErr("provider_error", 502, "Gemini Veo: no operation id returned");
    return j.name;
  }
  if (p === "runway") {
    if (!v.image) throw bad("Runway makes a video from a start image. Pick an image from the Media library (for example a poster) and try again.");
    const ratio = v.aspect === "16:9" ? "1280:720" : v.aspect === "1:1" ? "960:960" : "720:1280";
    const j = await jsonOk(`${c.base_url}/v1/image_to_video`, {
      method: "POST", timeout: 60000, headers: { "Content-Type": "application/json", Authorization: `Bearer ${c.api_key}`, "X-Runway-Version": c.api_version },
      body: JSON.stringify({ model: c.video_model, promptImage: v.image.url, promptText: s(v.prompt, 1000), ratio, duration: v.duration >= 8 ? 10 : 5 }),
    }, "Runway");
    if (!j.id) throw new AppErr("provider_error", 502, "Runway: no task id returned");
    return String(j.id);
  }
  if (p === "luma") {
    const body: Any = { prompt: v.prompt, model: c.video_model, aspect_ratio: v.aspect === "4:5" ? "3:4" : v.aspect, duration: v.duration >= 8 ? "9s" : "5s", resolution: "720p" };
    if (v.image) body.keyframes = { frame0: { type: "image", url: v.image.url } };
    const j = await jsonOk(`${c.base_url}/dream-machine/v1/generations`, {
      method: "POST", timeout: 60000, headers: { "Content-Type": "application/json", Authorization: `Bearer ${c.api_key}`, Accept: "application/json" }, body: JSON.stringify(body),
    }, "Luma");
    if (!j.id) throw new AppErr("provider_error", 502, "Luma: no generation id returned");
    return String(j.id);
  }
  if (p === "fal") {
    const body: Any = { prompt: v.prompt, aspect_ratio: v.aspect === "4:5" ? "9:16" : v.aspect };
    if (v.image) body.image_url = v.image.url;
    const j = await jsonOk(`${c.queue_url}/${c.video_model}`, {
      method: "POST", timeout: 60000, headers: { "Content-Type": "application/json", Authorization: `Key ${c.key}` }, body: JSON.stringify(body),
    }, "fal.ai");
    if (!j.request_id) throw new AppErr("provider_error", 502, "fal.ai: no request id returned");
    const base = `${c.queue_url}/${c.video_model.split("/").slice(0, 2).join("/")}/requests/${j.request_id}`;
    return JSON.stringify({ id: j.request_id, status_url: j.status_url || `${base}/status`, response_url: j.response_url || base });
  }
  throw bad(`${p} cannot make videos`);
}
type Poll = { state: "running"; progress?: number | null } | { state: "done"; url: string; headers?: Record<string, string> } | { state: "failed"; error: string };
const safeProviderUrl = (u: string, hosts: string[]) => {
  try { const x = new URL(u); return x.protocol === "https:" && hosts.some((h) => x.hostname === h || x.hostname.endsWith("." + h)); } catch { return false; }
};
async function videoPoll(st: Record<string, Any>, p: string, ref: string): Promise<Poll> {
  const c = aiConf(st, p);
  if (p === "gemini") {
    if (!/^[A-Za-z0-9._\/-]+$/.test(ref)) return { state: "failed", error: "bad operation id" };
    const j = await http(`${c.base_url}/v1beta/${ref}`, { headers: { "x-goog-api-key": c.api_key } }, "Gemini Veo");
    if (!j.done) return { state: "running" };
    if (j.error) return { state: "failed", error: s(j.error.message || JSON.stringify(j.error), 300) };
    const g = j.response?.generateVideoResponse || j.response || {};
    const uri = g.generatedSamples?.[0]?.video?.uri || g.generatedVideos?.[0]?.video?.uri;
    if (!uri) return { state: "failed", error: s(g.raiMediaFilteredReasons?.[0] || "Veo returned no video (it may have been blocked by the safety filter)", 300) };
    return { state: "done", url: uri, headers: safeProviderUrl(uri, ["googleapis.com"]) ? { "x-goog-api-key": c.api_key } : {} };
  }
  if (p === "runway") {
    const j = await jsonOk(`${c.base_url}/v1/tasks/${encodeURIComponent(ref)}`, { headers: { Authorization: `Bearer ${c.api_key}`, "X-Runway-Version": c.api_version } }, "Runway");
    if (j.status === "SUCCEEDED") return j.output?.[0] ? { state: "done", url: j.output[0] } : { state: "failed", error: "Runway returned no video" };
    if (j.status === "FAILED" || j.status === "CANCELLED") return { state: "failed", error: s(j.failure || j.failureCode || j.status, 300) };
    return { state: "running", progress: typeof j.progress === "number" ? Math.round(j.progress * 100) : null };
  }
  if (p === "luma") {
    const j = await jsonOk(`${c.base_url}/dream-machine/v1/generations/${encodeURIComponent(ref)}`, { headers: { Authorization: `Bearer ${c.api_key}`, Accept: "application/json" } }, "Luma");
    if (j.state === "completed") return j.assets?.video ? { state: "done", url: j.assets.video } : { state: "failed", error: "Luma returned no video" };
    if (j.state === "failed") return { state: "failed", error: s(j.failure_reason || "failed", 300) };
    return { state: "running" };
  }
  if (p === "fal") {
    let r: Any;
    try { r = JSON.parse(ref); } catch { return { state: "failed", error: "bad request id" }; }
    if (!safeProviderUrl(r.status_url, ["fal.run", "fal.ai"]) || !safeProviderUrl(r.response_url, ["fal.run", "fal.ai"])) return { state: "failed", error: "bad fal.ai link" };
    const auth = { Authorization: `Key ${c.key}` };
    const j = await jsonOk(r.status_url, { headers: auth }, "fal.ai");
    if (j.status !== "COMPLETED") return { state: "running" };
    let res: Any;
    try { res = await jsonOk(r.response_url, { headers: auth }, "fal.ai"); } catch (e) { return { state: "failed", error: s((e as AppErr).detail || (e as Error).message, 300) }; }
    const url = res.video?.url || res.videos?.[0]?.url;
    return url ? { state: "done", url } : { state: "failed", error: s(anyProviderMsg(res, 200) || "fal.ai returned no video", 300) };
  }
  return { state: "failed", error: `unknown provider ${p}` };
}

/* ---------- AI provider key tests ---------- */
async function aiTest(st: Record<string, Any>, p: string): Promise<Any> {
  if (!configured(st, p)) throw notConnected(AI_PROVIDERS[p].label);
  const c = aiConf(st, p);
  const L = AI_PROVIDERS[p].label;
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  switch (p) {
    case "gemini": { const j = await jsonOk(`${c.base_url}/v1beta/models?pageSize=50`, { headers: { "x-goog-api-key": c.api_key } }, L); return { models: (j.models || []).length, server_key: !!c._server_key }; }
    case "openai": { const j = await jsonOk(`${c.base_url}/v1/models`, { headers: bearer(c.api_key) }, L); return { models: (j.data || []).length }; }
    case "huggingface": { const j = await jsonOk("https://huggingface.co/api/whoami-v2", { headers: bearer(c.token) }, L); return { user: j.name || "" }; }
    case "cloudflare": { const j = await jsonOk(`${c.base_url}/client/v4/accounts/${c.account_id}/ai/models/search?per_page=1`, { headers: bearer(c.api_token) }, L); return { ok: j.success !== false }; }
    case "stability": { const j = await jsonOk(`${c.base_url}/v1/user/balance`, { headers: bearer(c.api_key) }, L); return { credits: Number(j.credits) || 0 }; }
    case "runway": { const j = await jsonOk(`${c.base_url}/v1/organization`, { headers: { ...bearer(c.api_key), "X-Runway-Version": c.api_version } }, L); return { credits: j.creditBalance ?? null }; }
    case "luma": { await jsonOk(`${c.base_url}/dream-machine/v1/generations?limit=1`, { headers: bearer(c.api_key) }, L); return { ok: true }; }
    case "elevenlabs": {
      const j = await jsonOk(`${c.base_url}/v1/user/subscription`, { headers: { "xi-api-key": c.api_key } }, L);
      return { tier: j.tier || "", characters_left: Math.max(0, (Number(j.character_limit) || 0) - (Number(j.character_count) || 0)) };
    }
    default: // fal, ideogram: no free "check my key" call; say so instead of pretending
      return { verified: false, note: `${L} has no free way to check a key. The key is saved; make one small test image to be sure.` };
  }
}

/* ============================== ai_generate (text kinds) ============================== */
const GEN_KINDS = ["lesson", "quiz", "video_script", "post", "ad_copy", "poster"] as const;
const CTAS = ["LEARN_MORE", "SIGN_UP", "APPLY_NOW", "CONTACT_US", "WHATSAPP_MESSAGE", "CALL_NOW"] as const;
const AI_SHAPES_V2: Record<string, string> = {
  ad_copy: `{"primary_text": [3 strings, each 90-250 characters, different angles: benefit, proof, offer], "headlines": [5 strings, each at most 40 characters], "descriptions": [3 strings, each at most 30 characters], "cta": one of ${CTAS.join("|")}}`,
  poster: `{"headline": string (at most 8 words), "subline": string (at most 16 words), "image_prompt": string (a detailed visual description of the poster picture: an inviting Indian interior scene, lighting, colours, camera angle; leave empty space at the top for text; do not ask for any words, letters or logos in the picture)}`,
};
function normalizeV2(kind: string, o: Any): Any {
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("not an object");
  if (kind === "ad_copy") {
    const primary_text = strArr(o.primary_text, 3, 1000), headlines = strArr(o.headlines, 5, 255), descriptions = strArr(o.descriptions, 3, 255);
    if (!primary_text.length || !headlines.length) throw new Error("ad copy missing text/headlines");
    const cta = CTAS.includes(o.cta) ? o.cta : "LEARN_MORE";
    return { primary_text, headlines, descriptions, cta };
  }
  const headline = s(o.headline, 200).trim(), image_prompt = s(o.image_prompt, 1500).trim();
  if (!headline || !image_prompt) throw new Error("poster missing headline/image_prompt");
  return { headline, subline: s(o.subline, 300).trim(), image_prompt };
}
const TEXT_IN_IMAGE = new Set(["ideogram", "openai", "gemini"]); // these draw readable text
async function generateText(st: Record<string, Any>, b: Record<string, Any>): Promise<Response> {
  const kind = oneOf(b.kind, "kind", GEN_KINDS);
  const topic = str(b.topic, "topic", { required: true, max: 300 });
  if (topic.length < 3) throw bad("topic is too short");
  const level = str(b.level, "level", { max: 40 }) || "beginner";
  const language = str(b.language, "language", { max: 30 }) || "English";
  const platform = kind === "post" ? (str(b.platform, "platform", { max: 30 }) || "Instagram") : "";
  const details = str(b.details, "details", { max: 600 });
  const aspect = kind === "poster" ? oneOf(b.aspect, "aspect", ASPECTS, "4:5") : "1:1";
  const chain = providerChain(st, "text", b.provider);
  const imgChain = kind === "poster" ? providerChain(st, "image", b.image_provider) : [];
  const cost = AI_COST[kind];
  let bal = await spendCredits(cost, `ai_generate:${kind}`);
  let savedMedia: Any = null;
  try {
    const shape = AI_SHAPES[kind] || AI_SHAPES_V2[kind];
    const what = kind === "ad_copy" ? "set of Facebook/Instagram ad texts" : kind === "poster" ? "poster idea for an ad" : kind.replace("_", " ");
    const prompt = `Create a ${what} about: "${topic}".
Student level: ${level}. Write it in ${language}${language.toLowerCase() === "english" ? "" : " (keep technical terms in English where usual)"}.${platform ? `\nPlatform: ${platform}.` : ""}${details ? `\nExtra details from the school: ${details}` : ""}
Return JSON exactly in this shape: ${shape}`;
    const gen = await withFallback(chain, async (p) => {
      let result: Any = null;
      for (let i = 0; i < 2 && !result; i++) {
        const txt = await aiText(st, p, prompt, AI_SYSTEM);
        let parsed: Any;
        try { parsed = parseJsonLoose(txt); } catch { if (i === 1) throw new Error("AI returned invalid JSON"); continue; }
        const norm = AI_SHAPES[kind] ? normalizeAi(kind, parsed, platform) : normalizeV2(kind, parsed);
        if (BANNED.test(JSON.stringify(norm)) && i === 0) continue; // one retry if it mentions what it must not
        result = norm;
      }
      if (!result) throw new Error("AI returned no usable content");
      return result;
    });
    const result = gen.result;
    let imageProvider = "", imageFallback: Any[] = [];
    if (kind === "poster") {
      const im = await withFallback(imgChain, async (p) => {
        const pr = TEXT_IN_IMAGE.has(p)
          ? `${result.image_prompt}\nPoster for ${SCHOOL_NAME}. Put this headline in large, clean, correctly spelled letters near the top: "${result.headline}". Smaller line below it: "${result.subline}". No other text.`
          : `${result.image_prompt}\nNo text, no letters, no logos, no watermark. Leave clean space at the top for a headline.`;
        return await aiImage(st, p, pr, aspect);
      });
      imageProvider = im.provider; imageFallback = im.fallback_from;
      savedMedia = await saveMedia(st, { kind: "image", ...im.result, source: `ai:${im.provider}`, prompt: result.image_prompt, title: result.headline });
      result.media_id = savedMedia.id; result.aspect = aspect; result.image_provider = imageProvider; result.text_in_image = TEXT_IN_IMAGE.has(imageProvider);
    }
    const { data } = await run(db().from("ai_content").insert({
      kind, prompt: s(`${topic} | level: ${level} | language: ${language}${platform ? " | " + platform : ""}${details ? " | " + details : ""}`, 600),
      result, status: "draft", credits: cost, provider: gen.provider, media_id: savedMedia?.id || null,
    }).select("*").single());
    await audit("ai_generate", { id: data.id, kind, topic: s(topic, 120), credits: cost, provider: gen.provider, ...(imageProvider ? { image_provider: imageProvider } : {}) });
    const media = savedMedia ? (await withUrls([savedMedia]))[0] : null;
    return out({ item: data, credits: bal, provider: gen.provider, fallback_from: gen.fallback_from, ...(media ? { media, image_provider: imageProvider, image_fallback_from: imageFallback } : {}) });
  } catch (e) {
    if (savedMedia) {
      await sto().remove([savedMedia.path]).catch(() => {});
      await db().from("media_assets").delete().eq("id", savedMedia.id);
    }
    bal = await addCredits(cost, `Refund: ${kind} generation failed`);
    const fb = e instanceof AppErr && e.extra.fallback_from ? { fallback_from: e.extra.fallback_from } : {};
    if (e instanceof AppErr && ["ai_not_ready", "file_too_large", "bad_input"].includes(e.code)) throw new AppErr(e.code, e.status, e.detail, { ...e.extra, credits: bal, refunded: cost });
    throw new AppErr("provider_error", 502, `AI could not create this right now. Your ${cost} credits were refunded. (${s((e as AppErr).detail || (e as Error).message, 200)})`, { credits: bal, refunded: cost, ...fb });
  }
}

/* ============================== Meta: ads, media, create ============================== */
const needId = (j: Any, what: string): string => {
  const id = j?.id === undefined || j?.id === null ? "" : String(j.id);
  if (!/^\d{3,30}$/.test(id)) throw new AppErr("provider_error", 502, `Meta did not return an id for the ${what}`);
  return id;
};
type MetaConn = { token: string; act: string; ver: string; m: Any };
function metaConn(st: Record<string, Any>): MetaConn {
  const c = metaAds(st);
  return { ...c, m: st.meta };
}
const mg = (c: MetaConn, path: string, params: Record<string, string> = {}, opts: { method?: string; form?: Record<string, string>; timeout?: number } = {}) =>
  graph(c.token, path, params, { ...opts, ver: c.ver });
const metaId = (v: unknown, field = "id") => {
  const t = str(v, field, { required: true, max: 30 });
  if (!/^\d{5,25}$/.test(t)) throw bad(`${field} must be a Meta id`);
  return t;
};
function mapCreative(cr: Any, videos: Record<string, Any>) {
  const oss = cr?.object_story_spec || {};
  const ld = oss.link_data || {}, vd = oss.video_data || {};
  const afs = cr?.asset_feed_spec || {};
  const video_id = vd.video_id || cr?.video_id || afs.videos?.[0]?.video_id || null;
  const type = video_id ? "video" : Array.isArray(ld.child_attachments) && ld.child_attachments.length ? "carousel" : "image";
  const v = video_id ? videos[video_id] || {} : {};
  const cta = vd.call_to_action || ld.call_to_action || {};
  return {
    id: cr?.id || null, type, thumbnail_url: cr?.thumbnail_url || vd.image_url || v.picture || null,
    image_url: cr?.image_url || ld.picture || ld.child_attachments?.[0]?.picture || null,
    video_id, video_source: v.source || null, video_length: v.length != null ? Number(v.length) : null,
    title: cr?.title || ld.name || vd.title || afs.titles?.[0]?.text || "", body: cr?.body || ld.message || vd.message || afs.bodies?.[0]?.text || "",
    call_to_action: cr?.call_to_action_type || cta.type || null, link: ld.link || cta.value?.link || cr?.link_url || null,
    cards: type === "carousel" ? ld.child_attachments.map((x: Any) => ({ name: x.name || "", link: x.link || null, image_url: x.picture || null })) : undefined,
  };
}
const CREATIVE_FIELDS = "id,object_type,thumbnail_url,image_url,video_id,title,body,call_to_action_type,link_url,object_story_spec,asset_feed_spec";
async function videoInfo(c: MetaConn, ids: string[]): Promise<Record<string, Any>> {
  if (!ids.length) return {};
  try {
    return await mg(c, "", { ids: ids.slice(0, 50).join(","), fields: "source,picture,length" });
  } catch (e) { console.error("video sources", (e as AppErr).detail); return {}; }
}
async function metaVideoStatus(c: MetaConn, vid: string): Promise<{ status: string; ready: boolean; thumbnail_url: string | null; length: number | null; progress: number | null; error?: string }> {
  const j = await mg(c, vid, { fields: "status,picture,length" });
  const vs = j.status?.video_status || "processing";
  let thumb: string | null = j.picture || null;
  if (vs === "ready") {
    try {
      const t = await mg(c, `${vid}/thumbnails`, { fields: "uri,is_preferred,width,height" });
      const list = t.data || [];
      thumb = (list.find((x: Any) => x.is_preferred) || list[0])?.uri || thumb;
    } catch (_e) { /* keep picture */ }
  }
  const err = vs === "error" ? s(j.status?.processing_phase?.errors?.[0]?.message || "Meta could not process this video", 300) : undefined;
  return { status: vs, ready: vs === "ready", thumbnail_url: thumb, length: j.length != null ? Number(j.length) : null, progress: j.status?.processing_progress ?? null, ...(err ? { error: err } : {}) };
}
/** upload a library file to the ad account. image -> image_hash now; video -> video_id (Meta fetches it, ready later) */
async function pushToMeta(c: MetaConn, row: Any): Promise<Any> {
  if (row.kind === "image") {
    if (row.meta_image_hash) return { kind: "image", image_hash: row.meta_image_hash, image_url: row.meta_image_url, ready: true };
    const bytes = await mediaBytes(row);
    const j = await mg(c, `${c.act}/adimages`, {}, { form: { bytes: b64encode(bytes) }, timeout: 120000 });
    const img: Any = Object.values(j.images || {})[0] || {};
    if (!img.hash) throw new AppErr("provider_error", 502, "Meta: no image hash returned");
    await run(db().from("media_assets").update({ meta_image_hash: img.hash, meta_image_url: img.url || null }).eq("id", row.id));
    row.meta_image_hash = img.hash; row.meta_image_url = img.url || null;
    return { kind: "image", image_hash: img.hash, image_url: img.url || null, ready: true };
  }
  if (row.kind !== "video") throw bad("Only images and videos can be used in ads");
  if (!row.meta_video_id) {
    const url = await signedUrl(row.path, 6 * 3600);
    if (!url) throw new AppErr("server_error", 500, "Storage: could not make a link for Meta");
    const j = await mg(c, `${c.act}/advideos`, {}, { form: { file_url: url, name: s(row.title || `Auxilium video ${String(row.id).slice(0, 8)}`, 100) }, timeout: 60000 });
    if (!j.id) throw new AppErr("provider_error", 502, "Meta: no video id returned");
    await run(db().from("media_assets").update({ meta_video_id: String(j.id), meta_video_status: "processing" }).eq("id", row.id));
    row.meta_video_id = String(j.id); row.meta_video_status = "processing";
  }
  if (row.meta_video_status === "ready" && row.meta_thumb_url) return { kind: "video", video_id: row.meta_video_id, thumbnail_url: row.meta_thumb_url, ready: true, pending: false };
  const vs = await metaVideoStatus(c, row.meta_video_id);
  const patch: Any = { meta_video_status: vs.status };
  if (vs.thumbnail_url) patch.meta_thumb_url = vs.thumbnail_url;
  await run(db().from("media_assets").update(patch).eq("id", row.id));
  Object.assign(row, patch);
  return { kind: "video", video_id: row.meta_video_id, thumbnail_url: vs.thumbnail_url, ready: vs.ready, pending: !vs.ready && vs.status !== "error", status: vs.status, progress: vs.progress, ...(vs.error ? { error: vs.error } : {}) };
}

const OBJ: Record<string, { objective: string; goal: string; dest?: string }> = {
  leads: { objective: "OUTCOME_LEADS", goal: "LEAD_GENERATION" },
  messages_whatsapp: { objective: "OUTCOME_ENGAGEMENT", goal: "CONVERSATIONS", dest: "WHATSAPP" },
  traffic: { objective: "OUTCOME_TRAFFIC", goal: "LINK_CLICKS", dest: "WEBSITE" },
  video_views: { objective: "OUTCOME_AWARENESS", goal: "THRUPLAY" },
  awareness: { objective: "OUTCOME_AWARENESS", goal: "REACH" },
};
const DEFAULT_AD_LINK = "https://learn.ab12.in/course/";
function parseTargeting(t: Any) {
  if (t !== undefined && t !== null && (typeof t !== "object" || Array.isArray(t))) throw bad("targeting must be an object");
  t = t || {};
  const countries = t.countries === undefined || t.countries === null ? ["IN"] : t.countries;
  if (!Array.isArray(countries) || countries.length > 25 || countries.some((x: unknown) => typeof x !== "string" || !/^[A-Z]{2}$/.test(x))) throw bad("targeting.countries must be 2-letter country codes like IN");
  const keyList = (v: unknown, field: string, max: number) => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > max) throw bad(`targeting.${field} must be a list (max ${max})`);
    return v.map((x: Any, i: number) => {
      const key = String(typeof x === "object" && x ? x.key : x ?? "");
      if (!/^\d{1,15}$/.test(key)) throw bad(`targeting.${field}[${i + 1}].key must be a Meta location key`);
      return { key, name: typeof x === "object" && x?.name ? s(x.name, 120) : undefined, radius: typeof x === "object" ? x?.radius : undefined };
    });
  };
  const regions = keyList(t.regions, "regions", 50).map((x) => ({ key: x.key, ...(x.name ? { name: x.name } : {}) }));
  const cities = keyList(t.cities, "cities", 250).map((x) => {
    const c: Any = { key: x.key };
    if (x.name) c.name = x.name;
    if (x.radius !== undefined && x.radius !== null && x.radius !== "") { c.radius = num(x.radius, "targeting.cities.radius", { int: true, min: 10, max: 80 }); c.distance_unit = "kilometer"; }
    return c;
  });
  const age_min = num(t.age_min, "targeting.age_min", { int: true, min: 18, max: 65 }) ?? 18;
  const age_max = num(t.age_max, "targeting.age_max", { int: true, min: 18, max: 65 }) ?? 65;
  if (age_max < age_min) throw bad("targeting.age_max must be at least age_min");
  const genders = t.genders === undefined || t.genders === null ? [] : t.genders;
  if (!Array.isArray(genders) || genders.some((g: unknown) => g !== 1 && g !== 2)) throw bad("targeting.genders must be [1], [2], [1,2] or []");
  const interests = t.interests === undefined || t.interests === null ? [] : t.interests;
  if (!Array.isArray(interests) || interests.length > 50) throw bad("targeting.interests must be a list (max 50)");
  const ints = interests.map((x: Any, i: number) => {
    if (!x || !/^\d{5,20}$/.test(String(x.id ?? ""))) throw bad(`targeting.interests[${i + 1}].id must be a Meta interest id`);
    return { id: String(x.id), name: s(x.name, 120) };
  });
  const geo: Any = regions.length || cities.length ? {} : { countries };
  if (regions.length) geo.regions = regions.map((r) => ({ key: r.key }));
  if (cities.length) geo.cities = cities.map((c: Any) => ({ key: c.key, ...(c.radius ? { radius: c.radius, distance_unit: "kilometer" } : {}) }));
  const spec: Any = { geo_locations: geo, age_min, age_max, targeting_automation: { advantage_audience: 0 } };
  const g = [...new Set(genders)];
  if (g.length === 1) spec.genders = g;
  if (ints.length) spec.flexible_spec = [{ interests: ints }];
  return { spec, summary: { countries: geo.countries || [], regions, cities, age_min, age_max, genders: g.length === 1 ? g : [1, 2], interests: ints } };
}
function placementsSpec(v: unknown) {
  if (v === undefined || v === null || v === "" || v === "advantage") return { advantage: true, platforms: null as string[] | null };
  if (typeof v !== "object" || Array.isArray(v)) throw bad('placements must be "advantage" or {facebook, instagram}');
  const o = v as Any;
  const platforms = [o.facebook ? "facebook" : "", o.instagram ? "instagram" : ""].filter(Boolean);
  if (!platforms.length) throw bad("Pick at least one placement: Facebook or Instagram");
  return { advantage: false, platforms };
}
type CreativeIn = { media_id: string; primary_text: string; headline: string; description: string; call_to_action: string; link: string; whatsapp_number: string; phone: string; lead_form_id: string };
function parseCreative(v: unknown, objective: string): CreativeIn {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("creative is required");
  const c = v as Any;
  const cta = objective === "messages_whatsapp" ? "WHATSAPP_MESSAGE" : oneOf(c.call_to_action, "creative.call_to_action", CTAS, "LEARN_MORE");
  if (cta === "WHATSAPP_MESSAGE" && objective !== "messages_whatsapp") throw bad("The WhatsApp button needs the goal 'Messages on WhatsApp'");
  const out: CreativeIn = {
    media_id: uuid(c.media_id, "creative.media_id"),
    primary_text: str(c.primary_text, "creative.primary_text", { required: true, max: 2000 }),
    headline: str(c.headline, "creative.headline", { required: true, max: 255 }),
    description: str(c.description, "creative.description", { max: 255 }),
    call_to_action: cta, link: httpsUrl(c.link, "creative.link") || DEFAULT_AD_LINK,
    whatsapp_number: c.whatsapp_number ? waId(c.whatsapp_number) : "",
    phone: c.phone ? phone(c.phone, "creative.phone") : "", lead_form_id: c.lead_form_id ? metaId(c.lead_form_id, "creative.lead_form_id") : "",
  };
  if (cta === "CALL_NOW" && !out.phone) throw bad("creative.phone is required for the Call now button");
  return out;
}
function storySpec(c: MetaConn, cr: CreativeIn, media: Any, leadForm: string) {
  let value: Any = { link: cr.link };
  if (cr.call_to_action === "WHATSAPP_MESSAGE") value = { app_destination: "WHATSAPP" };
  else if (cr.call_to_action === "CALL_NOW") value = { link: "tel:+" + cr.phone.replace(/\D/g, "").replace(/^(?=\d{10}$)/, "91") };
  else if (leadForm) value = { lead_gen_form_id: leadForm };
  const cta = { type: cr.call_to_action, value };
  const spec: Any = { page_id: c.m.page_id };
  if (c.m.ig_user_id) spec.instagram_user_id = c.m.ig_user_id;
  if (media.kind === "image") {
    spec.link_data = {
      image_hash: media.image_hash, link: cr.call_to_action === "WHATSAPP_MESSAGE" ? "https://api.whatsapp.com/send" : cr.link,
      message: cr.primary_text, name: cr.headline, call_to_action: cta, ...(cr.description ? { description: cr.description } : {}),
    };
  } else {
    spec.video_data = {
      video_id: media.video_id, image_url: media.thumbnail_url, message: cr.primary_text, title: cr.headline, call_to_action: cta,
      ...(cr.description ? { link_description: cr.description } : {}),
    };
  }
  return spec;
}
const PREVIEW_FORMATS = ["MOBILE_FEED_STANDARD", "INSTAGRAM_STANDARD", "INSTAGRAM_REELS"] as const;
const escAttr = (t: string) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
/** Meta returns an <iframe> snippet; rebuild a minimal one from its facebook.com src (never pass other HTML through) */
function previewOut(format: string, body: unknown) {
  const m = /src="([^"]+)"/i.exec(String(body || ""));
  const src = m ? m[1].replace(/&amp;/g, "&") : "";
  if (!src || !/^https:\/\/([a-z0-9-]+\.)*facebook\.com\//i.test(src)) return { format, error: "Meta returned no preview for this placement" };
  const w = /width="(\d+)"/i.exec(String(body))?.[1] || "540", h = /height="(\d+)"/i.exec(String(body))?.[1] || "690";
  return { format, iframe_src: src, width: +w, height: +h, html: `<iframe src="${escAttr(src)}" width="${w}" height="${h}" scrolling="yes" style="border:none" referrerpolicy="no-referrer"></iframe>` };
}
async function previews(c: MetaConn, src: { creative_id?: string; spec?: Any }, formats: readonly string[]) {
  return await Promise.all(formats.map(async (f) => {
    try {
      const j = src.creative_id
        ? await mg(c, `${src.creative_id}/previews`, { ad_format: f })
        : await mg(c, `${c.act}/generatepreviews`, { ad_format: f, creative: JSON.stringify({ object_story_spec: src.spec }) });
      return previewOut(f, j.data?.[0]?.body);
    } catch (e) { return { format: f, error: s((e as AppErr).detail || (e as Error).message, 300) }; }
  }));
}
function metaTime(v: unknown, field: string): string {
  if (v === undefined || v === null || v === "") return "";
  const t = String(v).trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(t) ? new Date(`${t}T00:00:00+05:30`) : new Date(t);
  if (isNaN(d.getTime()) || d.getUTCFullYear() < 2020 || d.getUTCFullYear() > 2100) throw bad(`${field} must be a date like 2026-12-26 or 2026-12-26T09:00:00+05:30`);
  return d.toISOString();
}

/* ============================== YouTube upload / Google Ads Demand Gen ============================== */
function ytOauthConf(st: Record<string, Any>) {
  const y = st.youtube || {}, g = st.google_ads || {};
  const client_id = y.client_id || g.client_id, client_secret = y.client_secret || g.client_secret;
  if (!y.oauth_refresh_token || !client_id || !client_secret) return null;
  return { client_id, client_secret, oauth_refresh_token: y.oauth_refresh_token };
}
const YT_UPLOAD_CHUNK = 8 * MB; // multiple of 256 KiB as YouTube requires
async function ytUpload(st: Record<string, Any>, row: Any, meta: { title: string; description: string; tags: string[]; privacy: string }) {
  const conf = ytOauthConf(st);
  if (!conf) throw notConnected("YouTube upload (Google sign-in with the youtube.upload permission)");
  const token = await gadsToken(conf);
  const size = Number(row.bytes);
  if (!(size > 0)) throw bad("The file size is unknown; upload the video again");
  const init = await fetchOk("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST", timeout: 30000,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(size), "X-Upload-Content-Type": row.mime },
    body: JSON.stringify({
      snippet: { title: meta.title, description: meta.description, tags: meta.tags, categoryId: "27" },
      status: { privacyStatus: meta.privacy, selfDeclaredMadeForKids: false, embeddable: true },
    }),
  }, "YouTube");
  const loc = init.headers.get("location") || "";
  await init.body?.cancel();
  if (!/^https:\/\/(www\.)?googleapis\.com\/upload\//.test(loc)) throw new AppErr("provider_error", 502, "YouTube: no upload address returned");
  const src = await signedUrl(row.path, 3600);
  if (!src) throw new AppErr("server_error", 500, "Storage: could not read the video");
  let start = 0, video: Any = null;
  for (let guard = 0; guard < 2000 && !video; guard++) {
    const end = Math.min(start + YT_UPLOAD_CHUNK, size) - 1;
    const part = await fetchOk(src, { headers: { Range: `bytes=${start}-${end}` }, timeout: 120000 }, "Storage");
    let chunk = new Uint8Array(await part.arrayBuffer());
    if (part.status === 200 && chunk.length === size && size > end - start + 1) chunk = chunk.slice(start, end + 1); // server ignored Range
    if (chunk.length !== end - start + 1) throw new AppErr("server_error", 500, `Storage: expected ${end - start + 1} bytes, got ${chunk.length}`);
    const r = await fetchOk(loc, {
      method: "PUT", timeout: 300000, redirect: "manual",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": row.mime, "Content-Range": `bytes ${start}-${end}/${size}` }, body: chunk,
    }, "YouTube", [308]);
    if (r.status === 308) {
      const rg = /bytes=0-(\d+)/.exec(r.headers.get("range") || "");
      await r.body?.cancel();
      start = rg ? Number(rg[1]) + 1 : start; // no Range header = nothing stored yet
      if (!rg && guard > 3) throw new AppErr("provider_error", 502, "YouTube is not accepting the upload");
      continue;
    }
    video = JSON.parse(await r.text() || "{}");
  }
  if (!video?.id) throw new AppErr("provider_error", 502, "YouTube: upload finished without a video id");
  return video;
}

/* ============================== v2 actions ============================== */
async function handleV2(act: string, b: Record<string, Any>): Promise<Response | null> {
  switch (act) {
    /* ---------- media library ---------- */
    case "media_upload_url": {
      const kind = oneOf(b.kind, "kind", ["image", "video"] as const);
      const ext = oneOf(String(b.ext ?? "").toLowerCase().replace(/^\./, ""), "ext", Object.keys(MEDIA_TYPES[kind].exts));
      const bytes = num(b.bytes, "bytes", { required: true, int: true, min: 1 })!;
      const st = await loadSettings();
      const lim = sizeLimit(st, kind);
      if (bytes > lim.bytes) throw tooLarge(bytes, lim.bytes, lim.why);
      const path = `${kind}/${ymNow()}/${crypto.randomUUID()}.${ext === "jpeg" ? "jpg" : ext}`;
      const { data } = await run(sto().createSignedUploadUrl(path));
      return out({ path: data?.path || path, signedUrl: data?.signedUrl, token: data?.token, mime: MEDIA_TYPES[kind].exts[ext], max_bytes: lim.bytes });
    }
    case "media_register": {
      const path = str(b.path, "path", { required: true, max: 200 });
      const m = MEDIA_PATH_RE.exec(path);
      if (!m || m[3]) throw bad("path is not an upload made with media_upload_url");
      const kind = oneOf(b.kind, "kind", ["image", "video"] as const);
      if (m[1] !== kind) throw bad("kind does not match the uploaded file");
      const mime = MEDIA_TYPES[kind].exts[m[4]];
      if (!mime) throw bad("file type is not allowed");
      if (b.mime && String(b.mime).split(";")[0].trim().toLowerCase() !== mime && !(mime === "image/jpeg" && b.mime === "image/jpg")) throw bad(`mime must be ${mime} for .${m[4]} files`);
      const st = await loadSettings();
      const lim = sizeLimit(st, kind);
      const info = await objectInfo(path);
      if (!info.exists) throw bad("The file was not found in storage. Upload it first, then register it.");
      const claimed = num(b.bytes, "bytes", { int: true, min: 1 });
      const size = info.size ?? claimed;
      if (size === null) throw bad("bytes is required");
      if (size > lim.bytes) {
        await removeObjects([path]).catch(() => {});
        throw tooLarge(size, lim.bytes, lim.why);
      }
      const row = {
        kind, path, mime, bytes: size, source: b.source === undefined || b.source === null || b.source === "" ? "upload" : oneOf(b.source, "source", ["upload", "studio"] as const),
        width: num(b.width, "width", { int: true, min: 1, max: 20000 }), height: num(b.height, "height", { int: true, min: 1, max: 20000 }),
        duration_sec: kind === "video" ? num(b.duration_sec, "duration_sec", { min: 0, max: 36000 }) : null,
        title: str(b.title, "title", { max: 200 }) || null,
      };
      const r = await db().from("media_assets").insert(row).select("*").single();
      if (r.error?.code === "23505") throw bad("This file is already in the library");
      if (r.error) throw new AppErr("server_error", 500, "Database: " + r.error.message);
      await audit("media_register", { id: r.data.id, kind, bytes: size });
      return out({ item: (await withUrls([r.data]))[0] });
    }
    case "media_list": {
      const kind = b.kind ? oneOf(b.kind, "kind", ["image", "video", "audio"] as const) : null;
      const source = b.source ? oneOf(b.source, "source", ["upload", "ai", "meta"] as const) : null;
      const limit = num(b.limit, "limit", { int: true, min: 1, max: 200 }) ?? 100;
      let q = db().from("media_assets").select("*");
      if (kind) q = q.eq("kind", kind);
      if (source === "ai") q = q.ilike("source", "ai:%"); else if (source) q = q.eq("source", source);
      const { data } = await run(q.order("created_at", { ascending: false }).limit(limit));
      const st = await loadSettings();
      return out({ items: await withUrls(data || []), limits: { image_mb: sizeLimit(st, "image").bytes / MB, video_mb: sizeLimit(st, "video").bytes / MB, plan_mb: storageMaxMb(st) } });
    }
    case "media_get": {
      const row = await getMedia(uuid(b.id));
      if (b.refresh_meta && row.meta_video_id && row.meta_video_status !== "ready") {
        try {
          const c = metaConn(await loadSettings());
          const vs = await metaVideoStatus(c, row.meta_video_id);
          const patch: Any = { meta_video_status: vs.status, ...(vs.thumbnail_url ? { meta_thumb_url: vs.thumbnail_url } : {}) };
          await run(db().from("media_assets").update(patch).eq("id", row.id));
          Object.assign(row, patch);
        } catch (e) { if (!(e instanceof AppErr) || !["provider_error", "not_connected"].includes(e.code)) throw e; row.meta_error = e.detail; }
      }
      return out({ item: (await withUrls([row]))[0] });
    }
    case "media_delete": {
      const row = await getMedia(uuid(b.id));
      await removeObjects([row.path, row.thumb_path]);
      await run(db().from("media_assets").delete().eq("id", row.id));
      await db().from("ai_content").update({ media_id: null }).eq("media_id", row.id);
      await audit("media_delete", { id: row.id, kind: row.kind, path: row.path });
      const note = row.meta_image_hash || row.meta_video_id || row.yt_video_id
        ? "Removed from the library. Copies already sent to Meta or YouTube stay there (ads that use them keep running)." : undefined;
      return out({ ok: true, ...(note ? { note } : {}) });
    }
    case "media_push_meta": {
      const row = await getMedia(uuid(b.id));
      const c = metaConn(await loadSettings());
      const r = await pushToMeta(c, row);
      await audit("media_push_meta", { id: row.id, kind: row.kind, image_hash: r.image_hash, video_id: r.video_id });
      return out({ ...r, item: (await withUrls([row]))[0] });
    }
    case "meta_video_status": {
      const vid = metaId(b.video_id, "video_id");
      const c = metaConn(await loadSettings());
      const vs = await metaVideoStatus(c, vid);
      await run(db().from("media_assets").update({ meta_video_status: vs.status, ...(vs.thumbnail_url ? { meta_thumb_url: vs.thumbnail_url } : {}) }).eq("meta_video_id", vid));
      return out({ video_id: vid, ...vs });
    }

    /* ---------- Ad video maker (free: no school credits; uses the school's own AI keys, e.g. Gemini's free daily quota) ---------- */
    case "advideo_script": {
      const st = await loadSettings();
      const language = oneOf(b.language || "English", "language", ADV_LANGS);
      const seconds = num(b.seconds, "seconds", { int: true, min: 15, max: 40 }) ?? 30;
      const scenes = num(b.scenes, "scenes", { int: true, min: 3, max: 8 }) ?? 5;
      const topic = str(b.topic, "topic", { max: 300 }) || "Join the home-study interior design course";
      const photos = Array.isArray(b.photos) ? b.photos.slice(0, 8).map((x: unknown) => s(x, 60).replace(/[^\w ,.-]/g, " ")).filter(Boolean) : [];
      const chain = providerChain(st, "text", b.provider);
      const words = Math.round(seconds * (language === "English" ? 2.2 : 1.6));
      const prompt = `Write a short video ad (a reel for Instagram, Facebook and YouTube Shorts) for ${SCHOOL_NAME}.
Idea from the school: "${topic}".
Facts you may use (use only these, add nothing else): home-study interior design courses, teaching since 1989; 24 topics, step by step; learn on your phone or laptop; drawing practice and a 3D studio to plan and furnish rooms; every assignment is checked and approved by a tutor; enrol at learn.ab12.in.
${photos.length ? `The video shows these pictures in order: ${photos.join("; ")}.\n` : ""}Language: ${language}. ${ADV_STYLE(language)}
The spoken script must be ${Math.max(20, words - 12)} to ${words} words, 4 to 7 short sentences, one idea per sentence, warm and confident. Start with a hook (a question or a bold line). End by asking people to join at learn.ab12.in.
Return JSON exactly in this shape: {"headline": string (opening title on screen, 2-5 words), "titles": [string] (exactly ${scenes - 1} short on-screen titles, 1-4 words each, one for each picture after the first), "script": string (the spoken words), "cta": string (2-4 words, e.g. "Join today")}`;
      const gen = await withFallback(chain, async (p) => {
        for (let i = 0; i < 2; i++) {
          let o: Any;
          const txt = await aiText(st, p, prompt, AI_SYSTEM); // provider errors (quota etc.) go to withFallback
          try { o = parseJsonLoose(txt); } catch { continue; }
          const r = {
            headline: s(o?.headline, 80).trim(), cta: s(o?.cta, 40).trim(), script: s(o?.script, 900).replace(/\s+/g, " ").trim(),
            titles: (Array.isArray(o?.titles) ? o.titles : []).slice(0, scenes - 1).map((x: unknown) => s(x, 50).trim()).filter(Boolean),
          };
          if (r.script.length < 20 || !r.headline) continue;
          if (BANNED.test(JSON.stringify(r)) && i === 0) continue;
          return r;
        }
        throw new AppErr("provider_error", 502, "The AI did not return a usable script. Please try again.");
      });
      await audit("advideo_script", { language, seconds, provider: gen.provider });
      return out({ ...gen.result, provider: gen.provider, fallback_from: gen.fallback_from });
    }
    case "advideo_voice": {
      const st = await loadSettings();
      const text = str(b.text, "text", { required: true, max: 900 }).replace(/\s+/g, " ").trim();
      if (text.length < 5) throw bad("text is too short");
      const language = oneOf(b.language || "English", "language", ADV_LANGS);
      const voice = b.voice ? str(b.voice, "voice", { max: 64 }) : "";
      if (voice && !/^[A-Za-z0-9_-]+$/.test(voice)) throw bad("voice must be a voice name");
      const order = providerChain(st, "voice", b.provider);
      const chain = order.includes("gemini") ? ["gemini", ...order.filter((p) => p !== "gemini")] : order; // Gemini first: it has a free tier
      const r = await withFallback(chain, (p) => aiVoice(st, p, p === "gemini" ? `${ADV_VOICE(language)}\n${text}` : text, p === "gemini" ? voice : ""));
      if (r.result.bytes.length > 8 * MB) throw new AppErr("provider_error", 502, "The voice file came back too large. Make the script shorter.");
      await audit("advideo_voice", { language, chars: text.length, provider: r.provider });
      return out({ audio_b64: b64encode(r.result.bytes), mime: r.result.mime, duration_sec: r.result.duration_sec, provider: r.provider, fallback_from: r.fallback_from });
    }

    /* ---------- Meta: running ads ---------- */
    case "meta_ads": {
      const rng = range(b.range);
      const c = metaConn(await loadSettings());
      const campaign = b.campaign_id ? metaId(b.campaign_id, "campaign_id") : "";
      const j = await mg(c, campaign ? `${campaign}/ads` : `${c.act}/ads`, {
        fields: `id,name,status,effective_status,created_time,campaign{id,name},adset{id,name},creative{${CREATIVE_FIELDS}},insights.date_preset(${META_PRESET[rng]}){${INSIGHT_FIELDS}}`,
        limit: "100",
      });
      const ads = j.data || [];
      const vids = [...new Set(ads.map((a: Any) => mapCreative(a.creative, {}).video_id).filter(Boolean))] as string[];
      const videos = await videoInfo(c, vids);
      const items = ads.map((a: Any) => ({
        id: a.id, name: a.name || "", status: a.status, effective_status: a.effective_status, created_time: a.created_time || null,
        campaign: a.campaign ? { id: a.campaign.id, name: a.campaign.name || "" } : null, adset: a.adset ? { id: a.adset.id, name: a.adset.name || "" } : null,
        creative: mapCreative(a.creative, videos), insights: mapInsights(a.insights?.data?.[0]),
      }));
      return out({ range: rng, items, has_more: !!j.paging?.next });
    }
    case "meta_ad_update": {
      const id = metaId(b.id);
      const status = oneOf(b.status, "status", ["ACTIVE", "PAUSED"] as const);
      const c = metaConn(await loadSettings());
      const cur = await mg(c, id, { fields: "id,name,status,account_id,campaign_id" });
      if (cur.account_id && `act_${cur.account_id}` !== c.act) throw bad("That ad belongs to another ad account");
      await mg(c, id, {}, { form: { status } });
      await audit("meta_ad_update", { id, name: cur.name, before: { status: cur.status }, after: { status } });
      return out({ ok: true, ad: { id, name: cur.name, status }, before: { status: cur.status } });
    }

    /* ---------- Meta: create ---------- */
    case "meta_targeting_search": {
      const type = oneOf(b.type, "type", ["adinterest", "adgeolocation"] as const);
      const q = str(b.q, "q", { required: true, max: 80 });
      const c = metaConn(await loadSettings());
      const params: Record<string, string> = { type, q, limit: "25" };
      if (type === "adgeolocation") {
        const lt = b.location_types === undefined ? ["region", "city"] : b.location_types;
        if (!Array.isArray(lt) || !lt.length || lt.some((x: unknown) => !["country", "region", "city", "zip"].includes(String(x)))) throw bad("location_types must be a list of country, region, city, zip");
        params.location_types = JSON.stringify(lt);
        const cc = str(b.country_code ?? "IN", "country_code", { max: 2 });
        if (cc) { if (!/^[A-Z]{2}$/.test(cc)) throw bad("country_code must be like IN"); params.country_code = cc; }
      }
      const j = await mg(c, "search", params);
      const items = (j.data || []).map((x: Any) => type === "adinterest"
        ? { id: String(x.id), name: x.name, audience_size_lower_bound: x.audience_size_lower_bound ?? null, audience_size_upper_bound: x.audience_size_upper_bound ?? null, path: x.path || [], topic: x.topic || "" }
        : { key: String(x.key), name: x.name, type: x.type, region: x.region || "", region_id: x.region_id ?? null, country_code: x.country_code || "", country_name: x.country_name || "" });
      return out({ items });
    }
    case "meta_delivery_estimate": {
      const objective = oneOf(b.objective, "objective", Object.keys(OBJ), "traffic");
      const t = parseTargeting(b.targeting);
      const c = metaConn(await loadSettings());
      try {
        const j = await mg(c, `${c.act}/delivery_estimate`, { targeting_spec: JSON.stringify(t.spec), optimization_goal: OBJ[objective].goal === "LEAD_GENERATION" ? "LINK_CLICKS" : OBJ[objective].goal });
        const d = j.data?.[0];
        if (!d || (d.estimate_mau_lower_bound == null && d.estimate_mau_upper_bound == null)) return out({ available: false, reason: "Meta did not return an estimate" });
        return out({ available: true, ready: d.estimate_ready !== false, mau_lower: Number(d.estimate_mau_lower_bound) || 0, mau_upper: Number(d.estimate_mau_upper_bound) || 0, dau: d.estimate_dau ?? null });
      } catch (e) {
        if (e instanceof AppErr && e.code === "provider_error") return out({ available: false, reason: e.detail });
        throw e;
      }
    }
    case "meta_ad_preview": {
      const c = metaConn(await loadSettings());
      const formats = b.formats === undefined ? PREVIEW_FORMATS : b.formats;
      if (!Array.isArray(formats) || !formats.length || formats.some((f: unknown) => !PREVIEW_FORMATS.includes(f as Any))) throw bad(`formats must be from: ${PREVIEW_FORMATS.join(", ")}`);
      if (b.creative_id) return out({ previews: await previews(c, { creative_id: metaId(b.creative_id, "creative_id") }, formats) });
      if (!c.m.page_id) throw notConnected("Facebook page (page_id)");
      const objective = oneOf(b.objective, "objective", Object.keys(OBJ), "traffic");
      const cr = parseCreative(b.creative, objective);
      const row = await getMedia(cr.media_id);
      const media = await pushToMeta(c, row);
      if (media.kind === "video" && !media.ready) throw new AppErr("media_processing", 409, "Meta is still processing this video. Try the preview again in a minute.", { video_id: media.video_id, status: media.status });
      const leadForm = objective === "leads" ? cr.lead_form_id || c.m.lead_form_id || "" : "";
      return out({ previews: await previews(c, { spec: storySpec(c, cr, media, leadForm) }, formats) });
    }
    case "meta_create_ad": {
      const objective = oneOf(b.objective, "objective", Object.keys(OBJ));
      const name = str(b.name, "name", { required: true, max: 120 });
      const budget = num(b.daily_budget, "daily_budget", { required: true, min: 100, max: 1000000 })!;
      const start = metaTime(b.start_time, "start_time"), end = metaTime(b.end_time, "end_time");
      if (end && Date.parse(end) < Date.now()) throw bad("end_time is in the past");
      if (end && Date.parse(end) - Date.parse(start || new Date().toISOString()) < 24 * 3600000) throw bad("The ad must run at least 24 hours (end_time is too soon)");
      const tg = parseTargeting(b.targeting);
      const pl = placementsSpec(b.placements);
      if (pl.platforms) tg.spec.publisher_platforms = pl.platforms;
      const cr = parseCreative(b.creative, objective);
      const st = await loadSettings();
      const c = metaConn(st);
      if (!c.m.page_id) throw notConnected("Facebook page (page_id)");
      const o = OBJ[objective];
      const adset: Record<string, string> = {
        name: s(`${name} – ad set`, 200), billing_event: "IMPRESSIONS", optimization_goal: o.goal, status: "PAUSED",
      };
      let leadForm = "";
      if (objective === "leads") {
        leadForm = cr.lead_form_id || c.m.lead_form_id || "";
        if (leadForm) { adset.destination_type = "ON_AD"; adset.promoted_object = JSON.stringify({ page_id: c.m.page_id }); }
        else if (c.m.pixel_id) { adset.optimization_goal = "OFFSITE_CONVERSIONS"; adset.destination_type = "WEBSITE"; adset.promoted_object = JSON.stringify({ pixel_id: c.m.pixel_id, custom_event_type: "LEAD" }); }
        else throw bad("Lead ads need a Meta instant form id (Settings > Meta > lead form id) or a Meta pixel id. Or pick the goal 'Website visits'.");
      } else if (objective === "messages_whatsapp") {
        adset.destination_type = "WHATSAPP";
        adset.promoted_object = JSON.stringify({ page_id: c.m.page_id, ...(cr.whatsapp_number ? { whatsapp_phone_number: cr.whatsapp_number } : {}) });
      } else if (o.dest) adset.destination_type = o.dest;
      const row = await getMedia(cr.media_id);
      if (objective === "video_views" && row.kind !== "video") throw bad("Video views ads need a video");
      // 1) media must be on the ad account before anything is created
      const media = await pushToMeta(c, row);
      if (media.kind === "video" && !media.ready) {
        if (media.error) throw new AppErr("provider_error", 502, `Meta: ${media.error}`);
        throw new AppErr("media_processing", 409, "Meta is still processing this video. Nothing was created yet — try again in a minute.", { video_id: media.video_id, status: media.status, progress: media.progress ?? null });
      }
      if (start) adset.start_time = start;
      if (end) adset.end_time = end;
      adset.targeting = JSON.stringify(tg.spec);
      const created: { type: string; id: string }[] = [];
      let step = "campaign";
      try {
        // budget lives on the campaign (Advantage campaign budget) so the Campaigns table can edit it later
        const camp = await mg(c, `${c.act}/campaigns`, {}, { form: {
          name, objective: o.objective, status: "PAUSED", special_ad_categories: "[]", daily_budget: String(toPaise(budget)), bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        } });
        created.push({ type: "campaign", id: needId(camp, "campaign") });
        step = "adset";
        const as = await mg(c, `${c.act}/adsets`, {}, { form: { ...adset, campaign_id: String(camp.id) } });
        created.push({ type: "adset", id: needId(as, "ad set") });
        step = "creative";
        const crt = await mg(c, `${c.act}/adcreatives`, {}, { form: { name: s(`${name} – creative`, 200), object_story_spec: JSON.stringify(storySpec(c, cr, media, leadForm)) } });
        created.push({ type: "creative", id: needId(crt, "creative") });
        step = "ad";
        const ad = await mg(c, `${c.act}/ads`, {}, { form: { name: s(`${name} – ad`, 200), adset_id: String(as.id), creative: JSON.stringify({ creative_id: String(crt.id) }), status: "PAUSED" } });
        created.push({ type: "ad", id: needId(ad, "ad") });
      } catch (e) {
        if (!(e instanceof AppErr)) throw e;
        const deleted: string[] = [], left_paused: { type: string; id: string }[] = [];
        for (const x of [...created].reverse()) {
          try { await mg(c, x.id, {}, { method: "DELETE" }); deleted.push(`${x.type}:${x.id}`); }
          catch (_e) { left_paused.push(x); }
        }
        await audit("meta_create_ad_failed", { name, objective, step, error: s(e.detail, 300), deleted, left_paused });
        const tail = left_paused.length ? ` Some parts could not be removed and were left PAUSED in Ads Manager: ${left_paused.map((x) => `${x.type} ${x.id}`).join(", ")}.` : created.length ? " Nothing was left behind." : "";
        throw new AppErr(e.code, e.status, `${e.detail || e.code} (while creating the ${step}).${tail}`, { ...e.extra, step, cleanup: { deleted, left_paused } });
      }
      const ids = Object.fromEntries(created.map((x) => [`${x.type}_id`, x.id]));
      await audit("meta_create_ad", { ...ids, name, objective, daily_budget: round2(budget), start_time: start || null, end_time: end || null, media_id: row.id });
      const pv = await previews(c, { creative_id: ids.creative_id }, PREVIEW_FORMATS);
      return out({
        ok: true, status: "PAUSED", ...ids, previews: pv,
        summary: { name, objective, daily_budget: round2(budget), start_time: start || null, end_time: end || null, targeting: tg.summary, placements: pl.advantage ? "advantage" : pl.platforms, media_kind: row.kind },
        ads_manager_url: `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${c.m.ad_account_id}&selected_campaign_ids=${ids.campaign_id}`,
      });
    }
    case "meta_publish": {
      const id = metaId(b.campaign_id, "campaign_id");
      const c = metaConn(await loadSettings());
      const camp = await mg(c, id, { fields: "id,name,status,objective,daily_budget,lifetime_budget,account_id" });
      if (camp.account_id && `act_${camp.account_id}` !== c.act) throw bad("That campaign belongs to another ad account");
      const [as, ads] = await Promise.all([
        mg(c, `${id}/adsets`, { fields: "id,name,status,daily_budget,start_time,end_time", limit: "50" }),
        mg(c, `${id}/ads`, { fields: "id,name,status", limit: "100" }),
      ]);
      const adsets = as.data || [], adList = ads.data || [];
      const times = (k: string) => adsets.map((x: Any) => x[k]).filter(Boolean).sort();
      const summary = {
        campaign_id: id, name: camp.name || "", status: camp.status, objective: camp.objective || "",
        daily_budget: camp.daily_budget ? minorToRupees(camp.daily_budget) : adsets.some((x: Any) => x.daily_budget) ? round2(adsets.reduce((t: number, x: Any) => t + (minorToRupees(x.daily_budget) || 0), 0)) : null,
        lifetime_budget: minorToRupees(camp.lifetime_budget), start_time: times("start_time")[0] || null, end_time: times("end_time").at(-1) || null,
        adsets: adsets.length, ads: adList.length,
      };
      if (b.dry_run) return out({ dry_run: true, summary });
      if (!adList.length) throw bad("This campaign has no ads to publish");
      const done: string[] = [];
      try {
        for (const x of adList) if (x.status !== "ACTIVE") { await mg(c, x.id, {}, { form: { status: "ACTIVE" } }); done.push(`ad:${x.id}`); }
        for (const x of adsets) if (x.status !== "ACTIVE") { await mg(c, x.id, {}, { form: { status: "ACTIVE" } }); done.push(`adset:${x.id}`); }
        if (camp.status !== "ACTIVE") { await mg(c, id, {}, { form: { status: "ACTIVE" } }); done.push(`campaign:${id}`); }
      } catch (e) {
        if (!(e instanceof AppErr)) throw e;
        await audit("meta_publish_failed", { campaign_id: id, done, error: s(e.detail, 300) });
        throw new AppErr(e.code, e.status, `${e.detail} — the campaign is still PAUSED, so nothing is spending.`, { ...e.extra, activated: done });
      }
      await audit("meta_publish", { campaign_id: id, name: camp.name, daily_budget: summary.daily_budget, start_time: summary.start_time, end_time: summary.end_time, activated: done });
      return out({ ok: true, summary: { ...summary, status: "ACTIVE" }, activated: done });
    }

    /* ---------- YouTube ---------- */
    case "yt_videos": {
      const y = (await loadSettings()).youtube;
      if (!y.api_key || !y.channel_id) throw notConnected("YouTube");
      const n = num(b.limit, "limit", { int: true, min: 1, max: 50 }) ?? 25;
      const ch = await ytChannel(y);
      return out({ channel_id: ch.id, items: await ytLatest(y, ch, n) });
    }
    case "yt_upload": {
      const row = await getMedia(uuid(b.media_id, "media_id"));
      if (row.kind !== "video") throw bad("Pick a video");
      const title = str(b.title, "title", { required: true, max: 100 });
      if (/[<>]/.test(title)) throw bad("title cannot contain < or >");
      const description = str(b.description, "description", { max: 5000 });
      if (/[<>]/.test(description)) throw bad("description cannot contain < or >");
      const tags = strList(b.tags, "tags", { max: 30, len: 60 });
      const privacy = oneOf(b.privacy, "privacy", ["unlisted", "private", "public"] as const, "unlisted");
      const st = await loadSettings();
      if (row.yt_video_id && !b.force) return out({ video_id: row.yt_video_id, url: `https://www.youtube.com/watch?v=${row.yt_video_id}`, already: true });
      const v = await ytUpload(st, row, { title, description, tags, privacy });
      await run(db().from("media_assets").update({ yt_video_id: v.id }).eq("id", row.id));
      await audit("yt_upload", { media_id: row.id, video_id: v.id, privacy });
      return out({
        video_id: v.id, url: `https://www.youtube.com/watch?v=${v.id}`, privacy: v.status?.privacyStatus || privacy, upload_status: v.status?.uploadStatus || "uploaded",
        note: "YouTube processes the video for a few minutes. If your Google Cloud project has not passed YouTube's API audit, YouTube keeps API uploads Private — change it to Unlisted in YouTube Studio.",
      });
    }
    case "gads_create_video_ad": {
      const st = await loadSettings();
      const g = st.google_ads;
      const ytId = b.yt_video_id ? str(b.yt_video_id, "yt_video_id", { max: 20 }) : b.media_id ? (await getMedia(uuid(b.media_id, "media_id"))).yt_video_id || "" : "";
      if (!/^[\w-]{11}$/.test(ytId)) throw bad("Upload the video to YouTube first (yt_video_id is missing)");
      const openUrl = "https://ads.google.com/aw/campaigns/new";
      if (!gadsReady(g)) throw notConnected("Google Ads");
      if (g.demand_gen_api === false) throw new AppErr("not_supported", 501, "Creating Demand Gen video ads from here is turned off. Open Google Ads and use the uploaded YouTube video.", { open_url: openUrl, yt_video_id: ytId });
      const name = str(b.name, "name", { required: true, max: 120 });
      const budget = num(b.daily_budget, "daily_budget", { required: true, min: 100, max: 1000000 })!;
      const finalUrl = httpsUrl(b.final_url, "final_url") || DEFAULT_AD_LINK;
      const headlines = strList(b.headlines, "headlines", { min: 1, max: 5, len: 40 });
      const longHeadline = str(b.long_headline, "long_headline", { max: 90 }) || headlines[0];
      const descriptions = strList(b.descriptions, "descriptions", { min: 1, max: 5, len: 90 });
      const bizName = str(b.business_name, "business_name", { max: 25 }) || (st.business.name.length <= 25 ? st.business.name : "");
      if (!bizName) throw bad("business_name is required (max 25 characters, e.g. Auxilium Interiors)");
      const geo = b.geo_target_ids === undefined ? ["2356"] : b.geo_target_ids; // 2356 = India
      if (!Array.isArray(geo) || !geo.length || geo.length > 50 || geo.some((x: unknown) => !/^\d{2,12}$/.test(String(x)))) throw bad("geo_target_ids must be Google geo target ids like 2356");
      const logo = b.logo_media_id ? await getMedia(uuid(b.logo_media_id, "logo_media_id")) : null;
      if (logo && logo.kind !== "image") throw bad("logo must be an image");
      const cid = g.customer_id, R = (t: string, n: number) => `customers/${cid}/${t}/${-n}`;
      const bidding = g.demand_gen_bidding === "maximize_clicks" ? { targetSpend: {} } : { maximizeConversions: {} };
      const ops: Any[] = [
        { campaignBudgetOperation: { create: { resourceName: R("campaignBudgets", 1), name: `${name} budget ${Date.now()}`, amountMicros: String(Math.round(budget * 1e6)), deliveryMethod: "STANDARD", explicitlyShared: false } } },
        { campaignOperation: { create: { resourceName: R("campaigns", 2), name, status: "PAUSED", advertisingChannelType: "DEMAND_GEN", campaignBudget: R("campaignBudgets", 1), containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING", ...bidding } } },
        ...geo.map((id: Any) => ({ campaignCriterionOperation: { create: { campaign: R("campaigns", 2), location: { geoTargetConstant: `geoTargetConstants/${id}` } } } })),
        { adGroupOperation: { create: { resourceName: R("adGroups", 3), name: `${name} ad group`, campaign: R("campaigns", 2), status: "ENABLED" } } },
        { assetOperation: { create: { resourceName: R("assets", 4), name: `${name} video ${ytId}`, youtubeVideoAsset: { youtubeVideoId: ytId } } } },
      ];
      if (logo) ops.push({ assetOperation: { create: { resourceName: R("assets", 5), name: `${name} logo ${Date.now()}`, imageAsset: { data: b64encode(await mediaBytes(logo)) } } } });
      ops.push({ adGroupAdOperation: { create: { adGroup: R("adGroups", 3), status: "ENABLED", ad: { name, finalUrls: [finalUrl], demandGenVideoResponsiveAd: {
        headlines: headlines.map((text) => ({ text })), longHeadlines: [{ text: longHeadline }], descriptions: descriptions.map((text) => ({ text })),
        videos: [{ asset: R("assets", 4) }], businessName: { text: bizName }, ...(logo ? { logoImages: [{ asset: R("assets", 5) }] } : {}),
      } } } } });
      let res: Any;
      try {
        res = await gadsCall(g, "googleAds:mutate", { mutateOperations: ops, ...(b.validate_only ? { validateOnly: true } : {}) });
      } catch (e) {
        if (e instanceof AppErr) { e.extra.open_url = openUrl; e.extra.yt_video_id = ytId; }
        throw e;
      }
      if (b.validate_only) return out({ ok: true, validate_only: true });
      const rn = (k: string) => (res.mutateOperationResponses || []).map((x: Any) => x[k]?.resourceName).find(Boolean) || "";
      const campaignRes = rn("campaignResult");
      const campaign_id = campaignRes.split("/").pop() || "";
      await audit("gads_create_video_ad", { campaign_id, name, daily_budget: round2(budget), yt_video_id: ytId });
      return out({
        ok: true, status: "PAUSED", campaign_id, campaign_resource: campaignRes, ad_group_id: rn("adGroupResult").split("/").pop() || "", yt_video_id: ytId,
        open_url: `https://ads.google.com/aw/campaigns?campaignId=${campaign_id}&__c=${cid}`,
      });
    }
    case "gads_publish": {
      const id = str(b.campaign_id, "campaign_id", { required: true, max: 30 });
      if (!/^\d{3,25}$/.test(id)) throw bad("campaign_id must be a Google Ads campaign id");
      const g = (await loadSettings()).google_ads;
      if (!gadsReady(g)) throw notConnected("Google Ads");
      await gadsCall(g, "campaigns:mutate", { operations: [{ update: { resourceName: `customers/${g.customer_id}/campaigns/${id}`, status: "ENABLED" }, updateMask: "status" }] });
      await audit("gads_publish", { campaign_id: id });
      return out({ ok: true, campaign: { id, status: "ENABLED" } });
    }

    /* ---------- AI media (image / video / voice) ---------- */
    case "ai_providers": return out(aiProvidersView(await loadSettings()));
    case "ai_media_start": {
      const task = oneOf(b.task, "task", ["image", "video", "voice"] as const);
      const st = await loadSettings();
      const prompt = task === "voice" ? str(b.text, "text", { required: true, max: 2500 }) : str(b.prompt, "prompt", { required: true, max: 1500 });
      if (prompt.length < 3) throw bad(task === "voice" ? "text is too short" : "prompt is too short");
      const aspect = oneOf(b.aspect, "aspect", ASPECTS, task === "video" ? "9:16" : "1:1");
      const duration = num(b.duration, "duration", { int: true, min: 4, max: 10 }) ?? 5;
      const voice = b.voice ? str(b.voice, "voice", { max: 64 }) : "";
      if (voice && !/^[A-Za-z0-9_-]+$/.test(voice)) throw bad("voice must be a voice id or name");
      let startImg: Any = null;
      if (task === "video" && b.image_media_id) {
        const im = await getMedia(uuid(b.image_media_id, "image_media_id"));
        if (im.kind !== "image") throw bad("image_media_id must be an image");
        startImg = im;
      }
      const chain = providerChain(st, task, b.provider);
      const cost = MEDIA_COST[task];
      let bal = await spendCredits(cost, `ai_media:${task}`);
      const { data: job } = await run(db().from("ai_jobs").insert({
        task, provider: chain[0], status: "queued", prompt: s(prompt, 2500), params: { aspect, duration, voice: voice || null, image_media_id: startImg?.id || null }, credits: cost,
      }).select("*").single());
      try {
        if (task === "video") {
          let image: VidIn["image"] = null;
          if (startImg) image = { url: (await signedUrl(startImg.path, 24 * 3600)) || "", mime: startImg.mime, bytes: chain.includes("gemini") ? await mediaBytes(startImg) : undefined };
          const r = await withFallback(chain, (p) => videoStart(st, p, { prompt, aspect, duration, image }));
          const patch = { status: "running", provider: r.provider, op_ref: r.result, fallback_from: r.fallback_from.length ? JSON.stringify(r.fallback_from) : null, updated_at: new Date().toISOString() };
          await run(db().from("ai_jobs").update(patch).eq("id", job.id));
          await audit("ai_media_start", { job_id: job.id, task, provider: r.provider, credits: cost });
          return out({ job: { ...job, ...patch }, credits: bal, provider: r.provider, fallback_from: r.fallback_from, note: AI_PROVIDERS[r.provider].note });
        }
        const r = await withFallback(chain, async (p) => task === "image" ? await aiImage(st, p, prompt, aspect) : await aiVoice(st, p, prompt, p === chain[0] ? voice : "")); // a voice id belongs to one provider
        const res: Any = r.result;
        const media = await saveMedia(st, {
          kind: task === "image" ? "image" : "audio", bytes: res.bytes, mime: res.mime, source: `ai:${r.provider}`, prompt,
          width: task === "image" ? res.width ?? DIMS[aspect][0] : null, height: task === "image" ? res.height ?? DIMS[aspect][1] : null,
          duration_sec: res.duration_sec ?? null,
        });
        const patch = { status: "done", provider: r.provider, result_media_id: media.id, fallback_from: r.fallback_from.length ? JSON.stringify(r.fallback_from) : null, updated_at: new Date().toISOString() };
        await run(db().from("ai_jobs").update(patch).eq("id", job.id));
        await audit("ai_media_start", { job_id: job.id, task, provider: r.provider, credits: cost, media_id: media.id });
        return out({ job: { ...job, ...patch }, media: (await withUrls([media]))[0], credits: bal, provider: r.provider, fallback_from: r.fallback_from, note: AI_PROVIDERS[r.provider].note });
      } catch (e) {
        bal = await addCredits(cost, `Refund: ${task} generation failed`);
        const msg = s((e as AppErr).detail || (e as Error).message, 300);
        await db().from("ai_jobs").update({ status: "failed", error: msg, updated_at: new Date().toISOString() }).eq("id", job.id);
        if (e instanceof AppErr && ["bad_input", "file_too_large"].includes(e.code)) throw new AppErr(e.code, e.status, e.detail, { ...e.extra, credits: bal, refunded: cost, job_id: job.id });
        throw new AppErr("provider_error", 502, `AI could not create this right now. Your ${cost} credits were refunded. (${msg})`, { credits: bal, refunded: cost, job_id: job.id, ...(e instanceof AppErr && e.extra.fallback_from ? { fallback_from: e.extra.fallback_from } : {}) });
      }
    }
    case "ai_job_get": {
      const id = uuid(b.id);
      const load = async () => {
        const { data } = await run(db().from("ai_jobs").select("*").eq("id", id).maybeSingle());
        if (!data) throw new AppErr("bad_input", 404, "Job not found");
        return data;
      };
      const reply = async (j: Any, extra: Any = {}) => {
        let media = null;
        if (j.result_media_id) { const { data } = await run(db().from("media_assets").select("*").eq("id", j.result_media_id).maybeSingle()); if (data) media = (await withUrls([data]))[0]; }
        return out({ job: j, media, ...extra });
      };
      let job = await load();
      if (job.status !== "running" || job.task !== "video") return await reply(job);
      const st = await loadSettings();
      const fail = async (error: string) => {
        const { data } = await run(db().from("ai_jobs").update({ status: "failed", error: s(error, 500), locked_at: null, updated_at: new Date().toISOString() }).eq("id", id).eq("status", "running").select("*"));
        let credits: number | undefined;
        if (data?.length) { // only the request that flipped it refunds
          credits = await addCredits(Number(job.credits) || 0, `Refund: video generation failed`);
          await audit("ai_job_failed", { job_id: id, provider: job.provider, error: s(error, 200) });
        }
        return await reply(await load(), credits !== undefined ? { credits, refunded: Number(job.credits) || 0 } : {});
      };
      if (Date.now() - Date.parse(job.created_at) > 45 * 60000) return await fail("The provider took more than 45 minutes; the job was stopped.");
      if (!configured(st, job.provider)) return await fail(`${AI_PROVIDERS[job.provider]?.label || job.provider} key was removed`);
      let poll: Poll;
      try { poll = await videoPoll(st, job.provider, job.op_ref || ""); }
      catch (e) {
        if (e instanceof AppErr && e.code === "provider_error") return await reply(job, { poll_error: e.detail }); // try again on the next poll
        throw e;
      }
      if (poll.state === "running") {
        await db().from("ai_jobs").update({ updated_at: new Date().toISOString() }).eq("id", id);
        return await reply(job, { progress: poll.progress ?? null });
      }
      if (poll.state === "failed") return await fail(poll.error);
      // done: one request downloads and saves (lock), others just report "running"
      const cutoff = new Date(Date.now() - 5 * 60000).toISOString();
      await db().from("ai_jobs").update({ locked_at: null }).eq("id", id).lt("locked_at", cutoff);
      const { data: claimed } = await run(db().from("ai_jobs").update({ locked_at: new Date().toISOString() }).eq("id", id).eq("status", "running").is("locked_at", null).select("id"));
      if (!claimed?.length) return await reply(await load(), { saving: true });
      try {
        const lim = sizeLimit(st, "video");
        const d = await downloadBytes(poll.url, AI_PROVIDERS[job.provider].label, lim.bytes, poll.headers || {});
        const media = await saveMedia(st, { kind: "video", bytes: d.bytes, mime: d.mime.startsWith("video/") ? d.mime : "video/mp4", source: `ai:${job.provider}`, prompt: job.prompt, duration_sec: job.params?.duration ?? null });
        await run(db().from("ai_jobs").update({ status: "done", result_media_id: media.id, locked_at: null, updated_at: new Date().toISOString() }).eq("id", id));
        await audit("ai_job_done", { job_id: id, provider: job.provider, media_id: media.id });
        job = await load();
        return await reply(job);
      } catch (e) {
        if (e instanceof AppErr && e.code === "file_too_large") return await fail(e.detail || "file too large");
        await db().from("ai_jobs").update({ locked_at: null }).eq("id", id);
        if (e instanceof AppErr && e.code === "provider_error") return await reply(await load(), { poll_error: e.detail });
        throw e;
      }
    }
    case "ai_jobs_list": {
      const { data } = await run(db().from("ai_jobs").select("*").order("created_at", { ascending: false }).limit(50));
      return out({ items: data || [] });
    }
  }
  return null;
}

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
          wa: { unread, connected: !!(st.whatsapp?.token && st.whatsapp?.phone_number_id) }, ads, credits: await creditBalance(),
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
        const key = oneOf(b.key, "key", ["business", "meta", "youtube", "google_ads", "whatsapp", "storage", "ai_providers"] as const);
        const value = b.value;
        if (!value || typeof value !== "object" || Array.isArray(value)) throw bad("value must be an object");
        const st = await loadSettings();
        const old = key === "business" ? { ...st.business } : { ...st[key] };
        const next: Any = { ...old };
        const changed: string[] = [], ignored: string[] = [];
        if (key === "ai_providers") {
          for (const [prov, v] of Object.entries(value)) {
            if (prov === "defaults") {
              if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("defaults must be an object");
              const d: Any = { ...(next.defaults || {}) };
              for (const [task, pv] of Object.entries(v as Any)) {
                if (!(task in TASK_ORDER)) { ignored.push(`defaults.${task}`); continue; }
                if (pv === null || pv === "") { delete d[task]; changed.push(`defaults.${task}`); continue; }
                if (typeof pv !== "string" || !AI_PROVIDERS[pv] || !AI_PROVIDERS[pv].tasks.includes(task as Task)) {
                  throw bad(`defaults.${task} must be one of: ${TASK_ORDER[task].join(", ")}`);
                }
                d[task] = pv; changed.push(`defaults.${task}`);
              }
              next.defaults = d;
              continue;
            }
            const pdef = AI_PROVIDERS[prov];
            if (!pdef) { ignored.push(prov); continue; }
            if (!v || typeof v !== "object" || Array.isArray(v)) throw bad(`${prov} must be an object`);
            next[prov] = applyFields(pdef.fields, { ...(next[prov] || {}) }, v as Any, changed, ignored, `${prov}.`);
          }
        } else applyFields(FIELDS[key], next, value, changed, ignored);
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
        if (key === "storage" && next.max_mb === undefined) delete next.max_mb;
        await audit("settings_save", { key, changed: [...new Set(changed)] }); // never log values (secrets)
        st[key] = next;
        return out({ ok: true, changed: [...new Set(changed)], ignored, ...(await settingsView(st)) });
      }
      case "integrations_test": {
        const name = oneOf(b.name, "name", ["meta", "youtube", "google_ads", "whatsapp", "youtube_upload", ...Object.keys(AI_PROVIDERS)]);
        const st = await loadSettings();
        try {
          let info: Any;
          if (AI_PROVIDERS[name]) {
            info = await aiTest(st, name);
          } else if (name === "youtube_upload") {
            const conf = ytOauthConf(st);
            if (!conf) throw notConnected("YouTube upload (Google sign-in)");
            const token = await gadsToken(conf);
            const j = await http(`${YT}/channels?part=snippet&mine=true`, { headers: { Authorization: `Bearer ${token}` } }, "YouTube");
            info = { channel: j.items?.[0]?.snippet?.title || "", channel_id: j.items?.[0]?.id || "" };
          } else if (name === "meta") {
            if (!st.meta.token) throw notConnected("Meta");
            const ver = graphVer(st.meta);
            const me = await graph(st.meta.token, "me", { fields: "id,name" }, { ver });
            info = { user: me.name || me.id };
            if (st.meta.ad_account_id) {
              const a = await graph(st.meta.token, `act_${st.meta.ad_account_id}`, { fields: "name,currency,account_status" }, { ver });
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
            const p = await graph(w.token, w.phone_number_id, { fields: "display_phone_number,verified_name,quality_rating" }, { ver: graphVer(w) });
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
        const { token, act: account, ver } = metaAds(await loadSettings());
        const j = await graph(token, `${account}/campaigns`, {
          fields: `id,name,status,effective_status,objective,daily_budget,lifetime_budget,insights.date_preset(${META_PRESET[rng]}){${INSIGHT_FIELDS}}`,
          limit: "100",
        }, { ver });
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
        const { token, act: account, ver } = metaAds(await loadSettings());
        const cur = await graph(token, id, { fields: "id,name,status,daily_budget,lifetime_budget,account_id" }, { ver });
        if (cur.account_id && `act_${cur.account_id}` !== account) throw bad("That campaign belongs to another ad account");
        if (budget !== null && !cur.daily_budget) throw bad("This campaign has no campaign-level daily budget (it uses ad set or lifetime budgets). Change it in Meta Ads Manager.");
        const form: Record<string, string> = {};
        if (status) form.status = status;
        if (budget !== null) form.daily_budget = String(toPaise(budget)); // Meta wants minor units (paise)
        await graph(token, id, {}, { form, ver });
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
        const ver = graphVer(m);
        if (m.page_id) {
          try {
            const p = await graph(m.token, m.page_id, { fields: "id,name,fan_count,followers_count,link,picture{url},instagram_business_account,access_token" }, { ver });
            if (!igId && p.instagram_business_account?.id) igId = p.instagram_business_account.id;
            let posts: Any[] = [];
            try {
              const pj = await graph(p.access_token || m.token, `${m.page_id}/posts`, {
                fields: "id,message,created_time,permalink_url,full_picture,likes.summary(true).limit(0),comments.summary(true).limit(0),shares", limit: "10",
              }, { ver });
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
              graph(m.token, igId, { fields: "id,username,name,followers_count,follows_count,media_count,profile_picture_url" }, { ver }),
              graph(m.token, `${igId}/media`, { fields: "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count", limit: "10" }, { ver }),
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
        const videos = await ytLatest(y, ch, 10);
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
          j = await graph(w.token, `${w.phone_number_id}/messages`, {}, { json: { messaging_product: "whatsapp", recipient_type: "individual", to: wa, type: "text", text: { preview_url: false, body: text } }, ver: graphVer(w) });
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
        return out({ credits, costs: AI_COST, media_costs: MEDIA_COST, log: data || [] });
      }
      case "ai_credits_add": {
        const amount = num(b.amount, "amount", { required: true, int: true, min: 1, max: 100000 })!;
        const note = str(b.note, "note", { max: 200 });
        const credits = await addCredits(amount, note ? `Added: ${note}` : "Added");
        await audit("ai_credits_add", { amount, note });
        return out({ ok: true, credits });
      }
      case "ai_generate": return await generateText(await loadSettings(), b);
      case "ai_list": {
        const kind = b.kind ? oneOf(b.kind, "kind", GEN_KINDS) : null;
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
    const v2 = await handleV2(act, b);
    if (v2) return v2;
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

async function ytLatest(y: Any, ch: Any, n: number): Promise<Any[]> {
  const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return [];
  const pl = await http(`${YT}/playlistItems?${new URLSearchParams({ part: "contentDetails", playlistId: uploads, maxResults: String(n), key: y.api_key })}`, {}, "YouTube");
  const ids = (pl.items || []).map((i: Any) => i.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return [];
  const vj = await http(`${YT}/videos?${new URLSearchParams({ part: "snippet,statistics,contentDetails,status", id: ids.join(","), key: y.api_key })}`, {}, "YouTube");
  return (vj.items || []).map((v: Any) => ({
    id: v.id, title: v.snippet?.title || "", published_at: v.snippet?.publishedAt || null,
    thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url || null,
    views: Number(v.statistics?.viewCount) || 0, likes: Number(v.statistics?.likeCount) || 0, comments: Number(v.statistics?.commentCount) || 0,
    duration: v.contentDetails?.duration || "", privacy: v.status?.privacyStatus || "public", url: `https://www.youtube.com/watch?v=${v.id}`,
  }));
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
