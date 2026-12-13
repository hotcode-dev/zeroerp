import {
  isSemverGte,
  isSemverLt,
  type OtaPublicKeyEntry,
  type OtaReleaseManifest,
} from "@zeroerp/contracts";
import { Hono } from "hono";
import { z } from "zod";
import { verifyOtaManifestSignature } from "./signing.ts";
import type { OtaObjectStore } from "./store.ts";

const CHANNEL_RE = /^[a-z0-9_-]{1,32}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const OtaReleaseManifestSchema = z.object({
  schemaVersion: z.literal(1),
  kid: z.string().min(1).max(64),
  channel: z.string().regex(CHANNEL_RE),
  version: z.string().regex(SEMVER_RE),
  minNativeVersion: z.string().regex(SEMVER_RE),
  bundleKey: z.string().startsWith("ota/bundles/"),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z.number().int().positive(),
  releasedAt: z.string().min(1),
  manifestSignature: z.string().min(1),
});

export const OtaLatestRequestSchema = z.object({
  platform: z.enum(["ios", "android"]),
  /** Native binary version (e.g. "0.1.0"). */
  version_build: z.string().regex(SEMVER_RE),
  /** Active OTA bundle version (e.g. "builtin" on fresh store install, or semver). */
  version_name: z.string().min(1).max(64),
  app_id: z.string().min(1).max(128),
  defaultChannel: z.string().regex(CHANNEL_RE).optional(),
});

export interface OtaRoutesConfig {
  store: OtaObjectStore;
  publicKeys: readonly OtaPublicKeyEntry[];
  publicOrigin: string;
  defaultChannel?: string;
  publicCdnBaseUrl?: string;
}

export function createOtaRoutes(config: OtaRoutesConfig): Hono {
  const app = new Hono();
  const fallbackChannel = config.defaultChannel?.trim() || "production";
  const cdnBase = config.publicCdnBaseUrl?.trim().replace(/\/+$/, "") || "";
  const originBase = config.publicOrigin.trim().replace(/\/+$/, "");

  app.post("/latest", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = OtaLatestRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          code: "INVALID_OTA_REQUEST",
          message: "Invalid OTA check payload.",
          issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
        400,
      );
    }

    const req = parsed.data;
    const channel = req.defaultChannel ?? fallbackChannel;
    if (!CHANNEL_RE.test(channel)) {
      return c.json({ code: "INVALID_CHANNEL", message: "Invalid OTA channel." }, 400);
    }

    const manifestBytes = await config.store.getBytes(`ota/channels/${channel}/latest.json`);
    if (!manifestBytes) {
      return c.json({ message: "up_to_date" }, 200);
    }

    let manifest: OtaReleaseManifest;
    try {
      const json = JSON.parse(new TextDecoder().decode(manifestBytes)) as unknown;
      manifest = OtaReleaseManifestSchema.parse(json);
    } catch {
      return c.json(
        { code: "OTA_MANIFEST_INVALID", message: "OTA release manifest is malformed." },
        503,
      );
    }

    if (manifest.channel !== channel || !verifyOtaManifestSignature(manifest, config.publicKeys)) {
      return c.json(
        { code: "OTA_MANIFEST_INVALID", message: "OTA release manifest signature is invalid." },
        503,
      );
    }

    // Native binary version (`version_build`) must satisfy `minNativeVersion`
    if (!isSemverGte(req.version_build, manifest.minNativeVersion)) {
      return c.json({ message: "up_to_date" }, 200);
    }

    // Fresh store installs report `version_name: "builtin"`
    const needsUpdate =
      req.version_name === "builtin"
        ? isSemverLt(req.version_build, manifest.version) || req.version_build !== manifest.version
        : isSemverLt(req.version_name, manifest.version);

    if (!needsUpdate) {
      return c.json({ message: "up_to_date" }, 200);
    }

    const url = cdnBase
      ? `${cdnBase}/${manifest.bundleKey}`
      : `${originBase}/api/ota/bundles/${channel}/${manifest.version}.zip`;

    return c.json(
      {
        version: manifest.version,
        url,
        checksum: manifest.sha256,
        manifest,
      },
      200,
    );
  });

  app.get("/bundles/:channel/:filename", async (c) => {
    const channel = c.req.param("channel");
    const filename = c.req.param("filename");
    if (!CHANNEL_RE.test(channel) || !filename.endsWith(".zip")) {
      return c.json({ code: "INVALID_BUNDLE_PATH", message: "Invalid OTA bundle path." }, 400);
    }
    const version = filename.slice(0, -4);
    if (!SEMVER_RE.test(version)) {
      return c.json({ code: "INVALID_VERSION", message: "Invalid OTA bundle version." }, 400);
    }

    const bundleKey = `ota/bundles/${channel}/${version}.zip`;
    const obj = await config.store.getStream(bundleKey);
    if (!obj) {
      return c.json({ code: "BUNDLE_NOT_FOUND", message: "OTA bundle not found." }, 404);
    }

    const headers = new Headers({
      "Content-Type": "application/zip",
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: `"${channel}-${version}"`,
    });
    if (obj.sizeBytes > 0) {
      headers.set("Content-Length", String(obj.sizeBytes));
    }
    return new Response(obj.stream, { status: 200, headers });
  });

  return app;
}
