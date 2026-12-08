import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { PdfRendererPort } from "@zeroerp/contracts/server";

export interface TypstRendererOptions {
  typstBinary?: string;
  timeoutMs?: number;
}

function resolveTypstBin(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.TYPST_BIN) return process.env.TYPST_BIN;
  const localBin = join(homedir(), ".local", "bin", "typst");
  if (existsSync(localBin)) return localBin;
  return "typst";
}

/**
 * Sandboxed Typst (`>= 0.13`) PDF renderer:
 * - Passes structured data strictly via a temporary JSON file located INSIDE `--root`
 * - Uses `--ignore-system-fonts` + explicit `--font-path` so bundled Thai fonts (`Sarabun`) render identically everywhere
 * - Enforces hard 15s subprocess timeout against malicious/runaway templates
 */
export class TypstPdfRenderer implements PdfRendererPort {
  private readonly bin: string;
  private readonly timeoutMs: number;

  constructor(opts: TypstRendererOptions = {}) {
    this.bin = resolveTypstBin(opts.typstBinary);
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  async render(input: {
    templatePath: string;
    rootDir: string;
    fontDirs: readonly string[];
    data: Record<string, unknown>;
    pdfStandard?: "a-3b";
  }): Promise<Uint8Array> {
    const absRoot = resolve(input.rootDir);
    const absTemplate = resolve(input.templatePath);
    if (!absTemplate.startsWith(absRoot)) {
      throw new Error(`Typst template ${absTemplate} escapes --root ${absRoot}`);
    }

    const token = randomUUID();
    // Place temp JSON data file inside `--root` so Typst's sandbox allows `json(sys.inputs.data_file)`
    const dataFilePath = join(absRoot, `.zeroerp-render-${token}.json`);
    const dataFileRel = `/${relative(absRoot, dataFilePath).replace(/\\/g, "/")}`;
    const outPdfPath = join(tmpdir(), `zeroerp-out-${token}.pdf`);

    await writeFile(dataFilePath, JSON.stringify(input.data), "utf8");

    const args = [
      this.bin,
      "compile",
      "--root",
      absRoot,
      "--ignore-system-fonts",
      ...input.fontDirs.flatMap((dir) => ["--font-path", resolve(dir)]),
      "--input",
      `data_file=${dataFileRel}`,
      ...(input.pdfStandard ? ["--pdf-standard", input.pdfStandard] : []),
      absTemplate,
      outPdfPath,
    ];

    try {
      const proc = Bun.spawn(args, {
        stdout: "pipe",
        stderr: "pipe",
      });

      const timeout = setTimeout(() => {
        proc.kill("SIGKILL");
      }, this.timeoutMs);

      const exitCode = await proc.exited;
      clearTimeout(timeout);

      if (exitCode !== 0) {
        const stderr = await new Response(proc.stderr).text();
        throw new Error(`Typst render failed (exit ${exitCode}): ${stderr.trim()}`);
      }

      const pdfBytes = await readFile(outPdfPath);
      return new Uint8Array(pdfBytes);
    } finally {
      await rm(dataFilePath, { force: true }).catch(() => undefined);
      await rm(outPdfPath, { force: true }).catch(() => undefined);
    }
  }
}
