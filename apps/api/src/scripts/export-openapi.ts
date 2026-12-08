import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApiApp } from "../app.ts";

/**
 * DB-less OpenAPI 3.1 document export for `openapi-typescript` SPA client codegen.
 */
const { app } = createApiApp({ runtime: null });
const doc = app.getOpenAPIDocument({
  openapi: "3.1.0",
  info: {
    title: "ZeroERP API",
    version: "1.0.0",
  },
});

const outPath = resolve(import.meta.dir, "../../openapi.json");
writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
console.log(`Exported OpenAPI 3.1 spec to ${outPath}`);
