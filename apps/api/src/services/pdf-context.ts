import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DbTx } from "@zeroerp/db";
import { TypstPdfRenderer } from "@zeroerp/runtime";

// Single source of truth for financially-critical PDF render paths
// (Typst templates dir + Thai Sarabun font dir), shared by all PDF services.
const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO_ROOT = resolve(API_ROOT, "../..");

export const TEMPLATES_DIR = join(API_ROOT, "templates");
export const SARABUN_FONT_DIR = join(REPO_ROOT, "packages/pack-th/fonts");

const renderer = new TypstPdfRenderer();

/** Renders a Typst document PDF from the shared templates directory. */
export async function renderDocPdf(
  templateName: string,
  data: Record<string, unknown>,
): Promise<Uint8Array> {
  return renderer.render({
    templatePath: join(TEMPLATES_DIR, templateName),
    rootDir: TEMPLATES_DIR,
    fontDirs: [SARABUN_FONT_DIR],
    data,
  });
}

/** Fetches an issuer entity row by id (throws if missing) inside the caller's org tx. */
export async function fetchEntity(tx: DbTx, entityId: string) {
  return tx
    .selectFrom("sys.entities")
    .selectAll()
    .where("id", "=", entityId)
    .executeTakeFirstOrThrow();
}
