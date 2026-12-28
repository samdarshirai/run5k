// A fake Notion API for local testing: node test/mock-notion.js
// Serves made-up sessions shaped like the real "Sessions" database.
const http = require("node:http");

const start = new Date(2026, 11, 21);
const iso = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
const rt = (s) => ({ rich_text: s ? [{ plain_text: s }] : [] });
let n = 0;
const page = (o) => {
  const id = (++n).toString(16).padStart(32, "0");
  return {
    id, url: "https://www.notion.so/Session-" + id,
    properties: {
      Session: { title: [{ plain_text: o.name }] }, Date: { date: { start: o.date } }, Week: { number: o.week },
      Phase: { select: { name: o.phase } }, Type: { select: { name: o.type } }, "Distance km": { number: o.km ?? null },
      "Target pace": rt(o.pace || ""), How: rt("Talk test: full sentences."), Status: { select: { name: o.status || "Planned" } },
      Result: rt(o.result || ""), Key: { checkbox: !!o.key }, "Actual km": { number: o.akm ?? null },
      "Pace s/km": { number: o.sec ?? null }, "Avg HR": { number: o.hr ?? null }, "Swap with": rt(""),
    },
  };
};
const pages = [
  page({ name: "Sample run", date: "2026-12-18", week: 0, phase: "Day 0", type: "Easy", km: 4, status: "Done", akm: 4, sec: 660, hr: 147, result: "4.00 km @ 11:00/km" }),
  page({ name: "Sample run", date: "2026-12-19", week: 0, phase: "Day 0", type: "Easy", km: 5, status: "Done", akm: 5, sec: 640, hr: 149, result: "5.00 km @ 10:40/km" }),
  page({ name: "Easy run 4 km", date: "2026-12-20", week: 0, phase: "Day 0", type: "Easy", km: 4 }),
];
for (let w = 1; w <= 14; w++) for (const [d, type, km, key] of [[0, "Strength"], [1, "Easy", 4], [2, "Easy", 4], [4, "Easy", 4], [4, "Strength"], [6, w === 14 ? "Race" : "Long", 5 + w * 0.3, true]]) {
  const dt = new Date(start); dt.setDate(start.getDate() + (w - 1) * 7 + d);
  pages.push(page({ name: type === "Strength" ? "Strength · 2 rounds" : type === "Race" ? "5K race · under 30:00" : `${type} run ${km.toFixed(1)} km`, date: iso(dt), week: w, phase: w < 5 ? "Base" : w < 9 ? "Speed" : w < 13 ? "Goal pace" : "Taper", type, km: type === "Strength" ? null : km, key, pace: type === "Race" ? "5:59 /km" : "" }));
}
const patches = [];

http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.headers.authorization !== "Bearer test-token") { res.writeHead(401); return res.end(JSON.stringify({ code: "unauthorized", message: "API token is invalid." })); }
    const q = req.url.match(/^\/v1\/databases\/([^/]+)\/query$/);
    if (q && req.method === "POST") {
      const b = JSON.parse(body || "{}"), from = b.start_cursor ? Number(b.start_cursor) : 0, size = b.page_size || 100;
      const slice = pages.slice(from, from + 40); // small pages to exercise pagination
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ results: slice, has_more: from + 40 < pages.length, next_cursor: from + 40 < pages.length ? String(from + 40) : null, _size: size }));
    }
    const p = req.url.match(/^\/v1\/pages\/([^/]+)$/);
    if (p && req.method === "PATCH") {
      const pg = pages.find((x) => x.id === p[1].replace(/-/g, ""));
      if (!pg) { res.writeHead(404); return res.end(JSON.stringify({ code: "object_not_found", message: "Not found" })); }
      const props = JSON.parse(body).properties; patches.push({ id: pg.id, props });
      Object.assign(pg.properties, props);
      res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(pg));
    }
    if (req.url === "/_patches") { res.writeHead(200); return res.end(JSON.stringify(patches)); }
    res.writeHead(404); res.end("{}");
  });
}).listen(4010, () => console.log("mock notion on :4010"));
