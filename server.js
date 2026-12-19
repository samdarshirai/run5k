// run5k — a tiny server for the 5K training app.
// It serves the app and passes data between the app and the Notion "Sessions" database,
// so the Notion key never reaches the browser. No dependencies: Node 18+ only.

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT) || 3000;
const NOTION_TOKEN = process.env.NOTION_TOKEN || "";
const NOTION_DB_ID = process.env.NOTION_DB_ID || "43b6b39db43081bab290f12ff33a4af7";
const PASSCODE = process.env.PASSCODE || "";
const NOTION_API = process.env.NOTION_API || "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const CACHE_MS = 60_000;

if (!NOTION_TOKEN || !PASSCODE) {
  console.error("Set NOTION_TOKEN and PASSCODE before starting (see README).");
  process.exit(1);
}

// ---------- Notion ----------
async function notion(method, url, body) {
  const res = await fetch(NOTION_API + url, {
    method,
    headers: {
      Authorization: "Bearer " + NOTION_TOKEN,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || "Notion error " + res.status);
    err.status = res.status === 429 ? 429 : 502;
    err.code = data.code || "notion_error";
    throw err;
  }
  return data;
}

const text = (p) => (p?.rich_text || p?.title || []).map((t) => t.plain_text).join("");

// Flatten a Notion page into the row shape the app reads.
function toRow(page) {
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

let cache = null; // { at, rows }
async function allRows() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const rows = [];
  let cursor;
  for (let i = 0; i < 10; i++) {
    const data = await notion("POST", `/databases/${NOTION_DB_ID}/query`, {
      page_size: 100,
      sorts: [{ property: "Date", direction: "ascending" }],
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    rows.push(...data.results.map(toRow));
    if (!data.has_more) break;
    cursor = data.next_cursor;
  }
  cache = { at: Date.now(), rows };
  return rows;
}

// Only these fields can be changed from the app.
const rt = (v) => ({ rich_text: v ? [{ type: "text", text: { content: String(v).slice(0, 2000) } }] : [] });
const num = (v) => ({ number: v === null || v === "" || v === undefined ? null : Number(v) });
const WRITABLE = {
  Status: (v) => {
    if (!["Planned", "Done", "Missed", "Moved", "Check"].includes(v)) throw bad("Unknown status");
    return ["Status", { select: { name: v } }];
  },
  "date:Date:start": (v) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw bad("Bad date");
    return ["Date", { date: { start: v } }];
  },
  "Actual km": (v) => ["Actual km", num(v)],
  "Pace s/km": (v) => ["Pace s/km", num(v)],
  "Avg HR": (v) => ["Avg HR", num(v)],
  Result: (v) => ["Result", rt(v)],
  "Swap with": (v) => ["Swap with", rt(v)],
};
function bad(msg) { const e = new Error(msg); e.status = 400; return e; }

async function updateRow(id, changes) {
  if (!/^[0-9a-f-]{32,36}$/i.test(id)) throw bad("Bad session id");
  const known = (await allRows()).some((r) => r.id.replace(/-/g, "") === id.replace(/-/g, ""));
  if (!known) throw bad("Not a session in your plan");
  const properties = {};
  for (const [k, v] of Object.entries(changes || {})) {
    if (k === "date:Date:is_datetime") continue;
    if (!WRITABLE[k]) throw bad("Can't change " + k);
    const [name, value] = WRITABLE[k](v);
    properties[name] = value;
  }
  if (!Object.keys(properties).length) throw bad("Nothing to change");
  await notion("PATCH", `/pages/${id}`, { properties });
  cache = null;
}

// ---------- passcode ----------
const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();
const PASS = digest(PASSCODE);
const fails = new Map(); // ip -> { n, until }
function checkPass(req) {
  const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket.remoteAddress;
  const f = fails.get(ip);
  if (f && f.until > Date.now()) { const e = new Error("Too many tries. Wait a few minutes."); e.status = 429; throw e; }
  const ok = crypto.timingSafeEqual(digest(req.headers["x-passcode"] || ""), PASS);
  if (!ok) {
    const n = (f?.n || 0) + 1;
    fails.set(ip, { n, until: n >= 5 ? Date.now() + 5 * 60_000 : 0 });
    const e = new Error("Wrong passcode"); e.status = 401; throw e;
  }
  fails.delete(ip);
}

// ---------- http ----------
const PUBLIC = path.join(__dirname, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };
const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'",
};

function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...SECURITY });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (c) => { s += c; if (s.length > 20_000) { reject(bad("Too large")); req.destroy(); } });
    req.on("end", () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(bad("Bad JSON")); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/healthz") return send(res, 200, { ok: true });
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      checkPass(req);
      return send(res, 200, { results: await allRows(), at: cache?.at || Date.now() });
    }
    const m = url.pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)$/);
    if (m && req.method === "PATCH") {
      checkPass(req);
      await updateRow(m[1], await readBody(req));
      return send(res, 200, { ok: true });
    }
    if (url.pathname.startsWith("/api/")) return send(res, 404, { error: "Not found" });
    // static files
    const file = path.normalize(path.join(PUBLIC, url.pathname === "/" ? "index.html" : url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, "Not found", "text/plain");
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": file.endsWith(".html") ? "no-cache" : "public, max-age=3600", ...SECURITY });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    send(res, status, { error: status >= 500 && status !== 502 ? "Server error" : e.message, code: e.code });
  }
});

server.listen(PORT, () => console.log("run5k on :" + PORT));
