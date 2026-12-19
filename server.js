// run5k on Node 18+ (Render, or locally). The API lives in src/core.mjs and is shared with the
// Cloudflare Worker (src/worker.mjs); this file only serves public/ and adapts Node's http to it.

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.PORT) || 3000;
if (!process.env.NOTION_TOKEN || !process.env.PASSCODE) {
  console.error("Set NOTION_TOKEN and PASSCODE before starting (see README).");
  process.exit(1);
}

const PUBLIC = path.join(__dirname, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };

import("./src/core.mjs").then(({ createApi, SECURITY }) => {
  const api = createApi(process.env);

  http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const chunks = [];
      for await (const c of req) { chunks.push(c); if (chunks.reduce((n, b) => n + b.length, 0) > 20_000) break; }
      const request = new Request(url, {
        method: req.method,
        headers: Object.entries(req.headers).filter(([, v]) => typeof v === "string"),
        body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
      });
      const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket.remoteAddress;
      const out = await api(request, ip);
      if (out) {
        res.writeHead(out.status, Object.fromEntries(out.headers));
        return res.end(Buffer.from(await out.arrayBuffer()));
      }
      // static files
      const file = path.normalize(path.join(PUBLIC, url.pathname === "/" ? "index.html" : url.pathname));
      if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory() || path.basename(file) === "_headers") {
        res.writeHead(404, { "Content-Type": "text/plain", ...SECURITY });
        return res.end("Not found");
      }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": /\.(html|js|webmanifest)$/.test(file) ? "no-cache" : "public, max-age=3600", ...SECURITY });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      console.error(e);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Server error" }));
    }
  }).listen(PORT, () => console.log("run5k on :" + PORT));
});
