import { randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export interface OtaObjectStream {
  stream: ReadableStream<Uint8Array>;
  sizeBytes: number;
}

export interface OtaObjectStore {
  putObject(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  getBytes(key: string): Promise<Uint8Array | null>;
  getStream(key: string): Promise<OtaObjectStream | null>;
}

/**
 * Strictly confines all OTA object store keys under `ota/` and blocks path traversal.
 */
export function assertValidOtaKey(key: string): string {
  if (!key.startsWith("ota/") || key.includes("..") || key.includes("\\") || key.includes("\0")) {
    throw new Error(`Invalid OTA object key: ${key}`);
  }
  if (!/^ota\/[a-zA-Z0-9._/-]+$/.test(key)) {
    throw new Error(`Invalid characters in OTA object key: ${key}`);
  }
  return key;
}

/**
 * Local filesystem `OtaObjectStore` using atomic temp-file + `rename()` writes
 * so concurrent `POST /api/ota/latest` reads never observe torn `latest.json` files.
 */
export class LocalFsOtaStore implements OtaObjectStore {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir);
  }

  private resolveSafePath(key: string): string {
    const safeKey = assertValidOtaKey(key);
    const full = resolve(this.rootDir, safeKey);
    if (!full.startsWith(`${this.rootDir}${sep}`)) {
      throw new Error(`OTA key escapes root directory: ${key}`);
    }
    return full;
  }

  async putObject(key: string, bytes: Uint8Array, _contentType: string): Promise<void> {
    const fullPath = this.resolveSafePath(key);
    await mkdir(dirname(fullPath), { recursive: true });
    const tmpPath = `${fullPath}.tmp-${randomBytes(8).toString("hex")}`;
    await writeFile(tmpPath, bytes);
    await rename(tmpPath, fullPath);
  }

  async getBytes(key: string): Promise<Uint8Array | null> {
    const fullPath = this.resolveSafePath(key);
    if (!existsSync(fullPath)) return null;
    const buf = await readFile(fullPath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  async getStream(key: string): Promise<OtaObjectStream | null> {
    const fullPath = this.resolveSafePath(key);
    if (!existsSync(fullPath)) return null;
    const info = await stat(fullPath);
    const nodeStream = createReadStream(fullPath);
    const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
    return { stream: webStream, sizeBytes: info.size };
  }
}

export interface S3OtaStoreConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle?: boolean;
}

export class S3OtaStore implements OtaObjectStore {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3OtaStoreConfig) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      ...(config.forcePathStyle !== undefined ? { forcePathStyle: config.forcePathStyle } : {}),
    });
  }

  async putObject(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    const safeKey = assertValidOtaKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
        Body: bytes,
        ContentType: contentType,
      }),
    );
  }

  async getBytes(key: string): Promise<Uint8Array | null> {
    const safeKey = assertValidOtaKey(key);
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: safeKey }),
      );
      if (!res.Body) return null;
      return await res.Body.transformToByteArray();
    } catch (err) {
      if ((err as { name?: string })?.name === "NoSuchKey") return null;
      throw err;
    }
  }

  async getStream(key: string): Promise<OtaObjectStream | null> {
    const safeKey = assertValidOtaKey(key);
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: safeKey }),
      );
      if (!res.Body) return null;
      const webStream = res.Body.transformToWebStream() as ReadableStream<Uint8Array>;
      return { stream: webStream, sizeBytes: res.ContentLength ?? 0 };
    } catch (err) {
      if ((err as { name?: string })?.name === "NoSuchKey") return null;
      throw err;
    }
  }
}

export function createOtaStoreFromEnv(): OtaObjectStore {
  const mode = (process.env.ZEROERP_OTA_STORE_MODE ?? "local").trim().toLowerCase();
  if (mode === "s3") {
    const bucket = process.env.ZEROERP_OTA_S3_BUCKET?.trim();
    if (!bucket) {
      throw new Error("ZEROERP_OTA_S3_BUCKET is required when ZEROERP_OTA_STORE_MODE=s3");
    }
    return new S3OtaStore({
      bucket,
      region: process.env.ZEROERP_OTA_S3_REGION?.trim() || "auto",
      ...(process.env.ZEROERP_OTA_S3_ENDPOINT?.trim()
        ? { endpoint: process.env.ZEROERP_OTA_S3_ENDPOINT.trim(), forcePathStyle: true }
        : {}),
    });
  }
  const dir = process.env.ZEROERP_OTA_LOCAL_DIR?.trim() || "./data/ota";
  return new LocalFsOtaStore(dir);
}
