import { existsSync } from "node:fs";
import { Glob } from "bun";

const APP_SRC = "apps/app/src";
if (!existsSync(APP_SRC)) {
  console.log("check-spa-purity: apps/app/src not present yet (skipping)");
  process.exit(0);
}

const forbidden = new Glob("**/{+*server,hooks.server}.{ts,js,mts,mjs}");
const hits: string[] = [];
for await (const file of forbidden.scan({ cwd: APP_SRC })) {
  hits.push(`${APP_SRC}/${file}`);
}

if (hits.length > 0) {
  console.error("SPA purity violation — forbidden SvelteKit server files found:");
  for (const h of hits) console.error(`  - ${h}`);
  process.exit(1);
}
console.log("check-spa-purity: OK");
