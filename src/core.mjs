// Shared API for the 5K app: passcode check plus reads and writes to the Notion "Sessions" database.
// Uses only web-standard APIs (fetch, Request, Response, crypto.subtle), so it runs both on
// Cloudflare Workers (src/worker.mjs) and on Node 18+ (server.js).

const NOTION_VERSION = "2022-06-28";
const CACHE_MS = 60_000;

export const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'",
};

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...SECURITY } });

function fail(status, msg, code) { const e = new Error(msg); e.status = status; e.code = code; return e; }

const text = (p) => (p?.rich_text || p?.title || []).map((t) => t.plain_text).join("");

// Flatten a Notion page into the row shape the app reads.
export function toRow(page) {
  const p = page.properties || {};
  return {
    url: page.url,
    id: page.id,
    Session: text(p["Session"]),
    "date:Date:start": p["Date"]?.date?.start || null,
    Week: p["Week"]?.number ?? null,
    Phase: p["Phase"]?.select?.name || "",
    Type: p["Type"]?.select?.name || "",
    "Distance km": p["Distance km"]?.number ?? null,
    "Target pace": text(p["Target pace"]),
    How: text(p["How"]),
    Status: p["Status"]?.select?.name || "Planned",
    Result: text(p["Result"]),
    Key: p["Key"]?.checkbox ? "__YES__" : "__NO__",
    "Actual km": p["Actual km"]?.number ?? null,
    "Pace s/km": p["Pace s/km"]?.number ?? null,
    "Avg HR": p["Avg HR"]?.number ?? null,
    "Swap with": text(p["Swap with"]),
  };
}

// Only these fields can be changed from the app.
const rt = (v) => ({ rich_text: v ? [{ type: "text", text: { content: String(v).slice(0, 2000) } }] : [] });
const num = (v) => ({ number: v === null || v === "" || v === undefined ? null : Number(v) });
const WRITABLE = {
  Status: (v) => {
    if (!["Planned", "Done", "Missed", "Moved", "Check"].includes(v)) throw fail(400, "Unknown status");
    return ["Status", { select: { name: v } }];
  },
  "date:Date:start": (v) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw fail(400, "Bad date");
    return ["Date", { date: { start: v } }];
  },
  "Actual km": (v) => ["Actual km", num(v)],
  "Pace s/km": (v) => ["Pace s/km", num(v)],
  "Avg HR": (v) => ["Avg HR", num(v)],
  Result: (v) => ["Result", rt(v)],
  "Swap with": (v) => ["Swap with", rt(v)],
};

const sha256 = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s))));
function sameBytes(a, b) { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }

// One instance per process (Node) or per isolate (Workers). The cache and the lockout live in memory.
export function createApi(env) {
  const TOKEN = env.NOTION_TOKEN || "";
  const PASSCODE = env.PASSCODE || "";
  const DB = env.NOTION_DB_ID || "43b6b39db43081bab290f12ff33a4af7";
  const BASE = env.NOTION_API || "https://api.notion.com/v1";
  let cache = null; // { at, rows }
  const fails = new Map(); // ip -> { n, until }
  let passDigest;

  async function notion(method, url, body) {
    const res = await fetch(BASE + url, {
      method,
      headers: { Authorization: "Bearer " + TOKEN, "Notion-Version": NOTION_VERSION, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw fail(res.status === 429 ? 429 : 502, data.message || "Notion error " + res.status, data.code || "notion_error");
    return data;
  }

  async function allRows() {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache;
    const rows = [];
    let cursor;
    for (let i = 0; i < 10; i++) {
      const data = await notion("POST", `/databases/${DB}/query`, {
        page_size: 100,
        sorts: [{ property: "Date", direction: "ascending" }],
        ...(cursor ? { start_cursor: cursor } : {}),
      });
      rows.push(...data.results.map(toRow));
      if (!data.has_more) break;
      cursor = data.next_cursor;
    }
    cache = { at: Date.now(), rows };
    return cache;
  }

  async function updateRow(id, changes) {
    if (!/^[0-9a-f-]{32,36}$/i.test(id)) throw fail(400, "Bad session id");
    const known = (await allRows()).rows.some((r) => r.id.replace(/-/g, "") === id.replace(/-/g, ""));
    if (!known) throw fail(400, "Not a session in your plan");
    const properties = {};
    for (const [k, v] of Object.entries(changes || {})) {
      if (k === "date:Date:is_datetime") continue;
      if (!WRITABLE[k]) throw fail(400, "Can't change " + k);
      const [name, value] = WRITABLE[k](v);
      properties[name] = value;
    }
    if (!Object.keys(properties).length) throw fail(400, "Nothing to change");
    await notion("PATCH", `/pages/${id}`, { properties });
    cache = null;
  }

  async function checkPass(request, ip) {
    const f = fails.get(ip);
    if (f && f.until > Date.now()) throw fail(429, "Too many tries. Wait a few minutes.");
    passDigest ??= await sha256(PASSCODE);
    if (!sameBytes(await sha256(request.headers.get("x-passcode") || ""), passDigest)) {
      const n = (f?.n || 0) + 1;
      fails.set(ip, { n, until: n >= 5 ? Date.now() + 5 * 60_000 : 0 });
      throw fail(401, "Wrong passcode");
    }
    fails.delete(ip);
  }

  async function readBody(request) {
    const s = await request.text();
    if (s.length > 20_000) throw fail(400, "Too large");
    try { return s ? JSON.parse(s) : {}; } catch { throw fail(400, "Bad JSON"); }
  }

  // Returns a Response for /api/* and /healthz, or null for anything else (static files).
  return async function handle(request, ip = "unknown") {
    const { pathname } = new URL(request.url);
    if (pathname === "/healthz") return json(200, { ok: true });
    if (!pathname.startsWith("/api/")) return null;
    try {
      if (!TOKEN || !PASSCODE) throw fail(500, "Server is missing NOTION_TOKEN or PASSCODE", "not_configured");
      if (pathname === "/api/sessions" && request.method === "GET") {
        await checkPass(request, ip);
        const { rows, at } = await allRows();
        return json(200, { results: rows, at });
      }
      const m = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)$/);
      if (m && request.method === "PATCH") {
        await checkPass(request, ip);
        await updateRow(m[1], await readBody(request));
        return json(200, { ok: true });
      }
      return json(404, { error: "Not found" });
    } catch (e) {
      const status = e.status || 500;
      if (!e.status) console.error(e);
      return json(status, { error: e.status ? e.message : "Server error", code: e.code });
    }
  };
}
