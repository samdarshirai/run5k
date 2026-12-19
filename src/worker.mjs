// Cloudflare Workers entry. Static files in public/ are served by Workers Static Assets
// (headers from public/_headers); only /api/* and /healthz reach this code.
import { createApi } from "./core.mjs";

let api;

export default {
  async fetch(request, env) {
    api ??= createApi(env);
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    return (await api(request, ip)) ?? env.ASSETS.fetch(request);
  },
};
