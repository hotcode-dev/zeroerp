# Mobile Release & Self-Hosted OTA Runbook

This runbook covers building, signing, submitting, and updating the ZeroERP Capacitor iOS/Android app (`dev.hotcode.zeroerp`) and the clean-room Apache 2.0 `@zeroerp/ota` service.

---

## 1. Ed25519 OTA Key Generation & Zero-Downtime Rotation

Generate an offline Ed25519 keypair (keep `privateKeyPem` exclusively in CI secrets / KMS; never deploy it to `apps/api` or `@zeroerp/ota`):

```bash
bun packages/ota/src/cli.ts keygen --kid 2026-q4
```

Configure the public keyset JSON (`ZEROERP_OTA_PUBLIC_KEYS`) for both the store binary build and the OTA server:

```json
[
  { "kid": "2026-q4", "publicKey": "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----" }
]
```

**Zero-Downtime Key Rotation:**
1. Generate a new key (`--kid 2027-q1`) and ship a store binary containing **both** `2026-q4` and `2027-q1` in `ZEROERP_OTA_PUBLIC_KEYS`.
2. Switch CI signing to `2027-q1` once deployed binaries support it.
3. Drop `2026-q4` in a later store release.

---

## 2. Building & Syncing the Official (or White-Label) Mobile App

1. Build the static SPA with build-time web version and pinned OTA public keys:
   ```bash
   ZEROERP_WEB_VERSION=0.1.0 \
   ZEROERP_DEFAULT_SERVER_URL="" \
   ZEROERP_OTA_URL="https://ota.zeroerpcloud.com/api/ota/latest" \
   ZEROERP_OTA_CHANNEL="production" \
   ZEROERP_OTA_PUBLIC_KEYS='[{"kid":"2026-q4","publicKey":"..."}]' \
   bun run build
   ```
2. Sync web assets into iOS and Android shells (override `ZEROERP_APP_ID` / `ZEROERP_APP_NAME` for self-hosted white-label builds):
   ```bash
   ZEROERP_APP_ID="dev.hotcode.zeroerp" \
   ZEROERP_APP_NAME="ZeroERP" \
   bun run --cwd apps/mobile sync
   ```
3. Open Xcode (`bun run --cwd apps/mobile open:ios`) or Android Studio (`bun run --cwd apps/mobile open:android`) to archive and sign with your Apple Distribution / Google Play Upload key.

---

## 3. Publishing a Signed OTA Update

```bash
# 1. Build the new static SPA bundle
ZEROERP_WEB_VERSION=0.1.1 bun run build

# 2. Zip apps/app/build
(cd apps/app/build && zip -r ../../ota-0.1.1.zip .)

# 3. Sign offline and publish to OtaObjectStore (local FS or S3/R2)
ZEROERP_OTA_STORE_MODE=s3 \
ZEROERP_OTA_S3_BUCKET=zeroerp-ota \
ZEROERP_OTA_S3_REGION=auto \
ZEROERP_OTA_S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com \
ZEROERP_OTA_PRIVATE_KEY="$(cat ota-2026-q4-private.pem)" \
bun packages/ota/src/cli.ts publish \
  --zip apps/ota-0.1.1.zip \
  --version 0.1.1 \
  --min-native 0.1.0 \
  --channel production \
  --kid 2026-q4
```

To enable `/api/ota/*` on `apps/api`, set:
* `ZEROERP_OTA_ENABLED=true`
* `ZEROERP_OTA_PUBLIC_KEYS='[...]'`
* `ZEROERP_OTA_STORE_MODE=local|s3` (plus `ZEROERP_OTA_LOCAL_DIR` or `ZEROERP_OTA_S3_*`)
* Optional `ZEROERP_OTA_PUBLIC_CDN_BASE_URL=https://cdn.example.com`

---

## 4. App Store & Google Play Review Checklist

* **Guideline 2.1 (Reviewer Demo Account):** Because onboarding is Server-URL-First, always provide a live demo server URL (`https://demo.zeroerpcloud.com`) and test reviewer credentials in App Store Connect / Play Console review notes.
* **Guideline 2.5.2 (OTA Compliance):** Note explicitly in review notes that OTA updates deliver only first-party HTML/CSS/JS bugfixes and UI assets signed by ZeroERP's pinned Ed25519 keys; third-party modules execute server-side only and render via Tier-1 declarative JSON schemas.
* **Privacy & Export:** `PrivacyInfo.xcprivacy` declares `CA92.1` (UserDefaults) and `C617.1` (FileTimestamp); `Info.plist` sets `ITSAppUsesNonExemptEncryption: false` and `NSAllowsArbitraryLoads: false`.
* **Self-Hosted TLS:** Never disable ATS in release builds. Self-hosted corporate servers must use Let's Encrypt, Tailscale HTTPS, or an MDM-installed root CA.
