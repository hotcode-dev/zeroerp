import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { UuidSchema } from "@zeroerp/contracts";
import type { BlobPutResult, BlobStore } from "@zeroerp/contracts/server";

export function makeTenantBlobKey(orgId: string, entityId: string, sha256: string): string {
  const validOrg = UuidSchema.parse(orgId);
  const validEntity = UuidSchema.parse(entityId);
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("Invalid SHA-256 hex digest");
  }
  return `${validOrg}/${validEntity}/${sha256}`;
}

export class LocalFsBlobStore implements BlobStore {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir);
  }

  private safePath(blobKey: string): string {
    const target = resolve(this.rootDir, blobKey);
    if (!target.startsWith(`${this.rootDir}/`)) {
      throw new Error(`Invalid blob key path traversal: ${blobKey}`);
    }
    return target;
  }

  async put(
    orgId: string,
    entityId: string,
    bytes: Uint8Array,
    _mimeType: string,
  ): Promise<BlobPutResult> {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const blobKey = makeTenantBlobKey(orgId, entityId, sha256);
    const fullPath = this.safePath(blobKey);
    await mkdir(dirname(fullPath), { recursive: true });
    if (!existsSync(fullPath)) {
      await writeFile(fullPath, bytes);
    }
    return { blobKey, sha256, byteSize: bytes.byteLength };
  }

  async getStream(blobKey: string): Promise<ReadableStream<Uint8Array> | null> {
    const fullPath = this.safePath(blobKey);
    if (!existsSync(fullPath)) return null;
    return Readable.toWeb(createReadStream(fullPath)) as ReadableStream<Uint8Array>;
  }

  async exists(blobKey: string): Promise<boolean> {
    return existsSync(this.safePath(blobKey));
  }
}

export interface S3BlobStoreConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export class S3BlobStore implements BlobStore {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3BlobStoreConfig) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint, forcePathStyle: true } : {}),
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async put(
    orgId: string,
    entityId: string,
    bytes: Uint8Array,
    mimeType: string,
  ): Promise<BlobPutResult> {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const blobKey = makeTenantBlobKey(orgId, entityId, sha256);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: blobKey,
        Body: bytes,
        ContentType: mimeType,
      }),
    );
    return { blobKey, sha256, byteSize: bytes.byteLength };
  }

  async getStream(blobKey: string): Promise<ReadableStream<Uint8Array> | null> {
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: blobKey }),
      );
      if (!res.Body) return null;
      return res.Body.transformToWebStream();
    } catch {
      return null;
    }
  }

  async exists(blobKey: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: blobKey }));
      return true;
    } catch {
      return false;
    }
  }

  async presign(blobKey: string, ttlSec: number): Promise<string> {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: blobKey }), {
      expiresIn: ttlSec,
    });
  }
}

export function createBlobStoreFromEnv(
  env: Record<string, string | undefined> = process.env,
): BlobStore {
  if (env.ZEROERP_BLOB_BACKEND === "s3") {
    const bucket = env.ZEROERP_S3_BUCKET;
    const accessKeyId = env.ZEROERP_S3_ACCESS_KEY_ID;
    const secretAccessKey = env.ZEROERP_S3_SECRET_ACCESS_KEY;
    if (!bucket || !accessKeyId || !secretAccessKey) {
      throw new Error(
        "ZEROERP_S3_BUCKET, ACCESS_KEY_ID, and SECRET_ACCESS_KEY are required for s3 backend",
      );
    }
    return new S3BlobStore({
      bucket,
      region: env.ZEROERP_S3_REGION ?? "auto",
      ...(env.ZEROERP_S3_ENDPOINT ? { endpoint: env.ZEROERP_S3_ENDPOINT } : {}),
      accessKeyId,
      secretAccessKey,
    });
  }
  return new LocalFsBlobStore(env.ZEROERP_BLOB_LOCAL_DIR ?? join(process.cwd(), ".zeroerp-blobs"));
}
