// Build a single-file Worker bundle with the public/ assets embedded.
//
// Why: wrangler is not logged in on this machine, so deploys go through the
// Cloudflare API with this bundle. The wrapper provides an ASSETS stub
// (same interface src/index.ts expects from the Workers Assets binding)
// with ETag/304 support so repeat visits revalidate cheaply.
//
// Usage: node scripts/build-bundle.mjs [outfile]   (default: /tmp/movie-library-worker.js)
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2] || "/tmp/movie-library-worker.js";

const bundled = await build({
  entryPoints: [join(root, "src/index.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  write: false,
});
let code = bundled.outputFiles[0].text;
// Strip esbuild's export block; the wrapper below becomes the entry and
// calls the bundled default export (whatever esbuild named it).
const exportMatch = code.match(/export\s*\{([^}]*)\};?\s*$/);
const defaultName = exportMatch?.[1].match(/(\w+)\s+as\s+default/)?.[1];
if (!defaultName) throw new Error("bundle shape changed; check esbuild output");
code = code.slice(0, exportMatch.index);

const TYPES = {
  "index.html": "text/html; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
};
const assets = {};
const etags = {};
for (const name of Object.keys(TYPES)) {
  assets[name] = readFileSync(join(root, "public", name), "utf8");
  etags[name] = '"' + createHash("sha256").update(assets[name]).digest("hex").slice(0, 16) + '"';
}

const wrapper = `
var ASSETS = ${JSON.stringify(assets)};
var ETAGS = ${JSON.stringify(etags)};
var TYPES = ${JSON.stringify(TYPES)};
var entry_default = {
  async fetch(req, env, ctx) {
    const stub = { fetch: async (r) => {
      const p = new URL(r.url).pathname;
      const name = ASSETS[p.slice(1)] ? p.slice(1) : "index.html";
      const etag = ETAGS[name];
      if (r.headers.get("if-none-match") === etag) {
        return new Response(null, { status: 304, headers: { "etag": etag } });
      }
      return new Response(ASSETS[name], {
        headers: { "content-type": TYPES[name], "etag": etag },
      });
    } };
    return ${defaultName}.fetch(req, { ...env, ASSETS: stub }, ctx);
  }
};
export { entry_default as default };
`;

writeFileSync(out, code + wrapper);
console.log(`wrote ${out} (${(code + wrapper).length} bytes)`);
