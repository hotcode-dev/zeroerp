# Phase 1 Operational Exit Gates Runbook (G1 & G6)

This runbook covers the two operational exit gates required to close Phase 1 in [zeroerp_v1_architecture.md](../designs/zeroerp_v1_architecture.md):

1. **G6 (External Thai CPA Sign-Off — Open Question 1):** Generate and send the deterministic Thai statutory review packet to your external Thai CPA partner.
2. **G1 (30-Day Live Pre-Incorporation Operations):** Launch HotCode's pre-incorporation workspace on live data and verify `0.00` bank/Wise variance across 30 consecutive days.

---

## Part 1 — Goal G6: External Thai CPA Sign-Off Packet

### 1. Generate the Packet

Requires `typst >= 0.13` on `PATH` (no running database required):

```bash
bun run cpa:pack
```

This creates `output/cpa-review-pack/` containing:

- `CPA_VERIFICATION_CHECKLIST.md` — bilingual Thai/English sign-off sheet with exact debit/credit tables for all 6 golden scenarios.
- `pdfs/` — 5 compiled Typst PDFs with embedded `Sarabun` fonts, Buddhist Era dates (`CE + 543`), and `bahttext` (`บาทถ้วน`):
  - `01-invoice-nonvat.pdf`
  - `02-tax-invoice-receipt-cuj4.pdf`
  - `03-credit-note-section86-10.pdf`
  - `04-wht-50-tawi-pnd53.pdf`
  - `05-wht-50-tawi-grossup-onetime.pdf`
- `reports/` — `.xlsx` and UTF-8 BOM `.csv` RD Prep exports (`pp30`, `pnd3`, `pnd53`, `pp36`, `amendments`) plus `trial-balance-cuj4.csv` and `general-ledger-cuj4.csv`.

### 2. Archive and Send to Your Thai CPA Partner

```bash
tar -czf output/zeroerp-g6-cpa-review-pack.tar.gz -C output cpa-review-pack
```

Ask your CPA to review `CPA_VERIFICATION_CHECKLIST.md`, open the `.xlsx` / `.csv` files in Excel / RD Prep, inspect the Thai PDFs, and mark either **Approved** or list required column/wording adjustments.

---

## Part 2 — Goal G1: 30-Day Live Pre-Incorporation Operations

### 1. Configure Live `.env`

Copy `.env.example` to `.env` and set production secrets and live integrations:

```bash
# Replace all dev secrets with 32+ byte random strings:
ZEROERP_JWT_SECRET=...
ZEROERP_PAIRING_SECRET=...
ZEROERP_COOKIE_SECURE=true # set false only for http://localhost

# Live Gemini Vision OCR (BYOK):
ZEROERP_AI_MODE=gemini
GEMINI_API_KEY=...
ZEROERP_AI_PRIMARY_MODEL=gemini-2.5-flash
ZEROERP_AI_ESCALATION_MODEL=gemini-2.5-pro
ZEROERP_MONTHLY_OCR_CAP=1000

# Live Telegram Receipt/Slip Capture (use `polling` for local/NAT host, or `webhook` behind HTTPS):
ZEROERP_TELEGRAM_MODE=polling
ZEROERP_TELEGRAM_BOT_TOKEN=...
ZEROERP_TELEGRAM_WEBHOOK_SECRET=... # required even in polling mode for worker -> API webhook auth
```

*(Inside `docker compose up`, `worker` automatically sets `ZEROERP_API_INTERNAL_URL=http://api:3000` so polling updates forward cleanly to the API container.)*

### 2. Start & Bootstrap

```bash
docker compose up -d postgres
bun run db:migrate
bun run db:seed # or create your real HotCode pre-inc entity via Settings -> Legal Entity
```

Start API + worker (either via `docker compose up -d` or `bun run dev` + `bun apps/api/src/worker.ts`).

### 3. Pair Telegram & External MCP Client

1. **Telegram:** In the web app (`Settings -> Chat Integrations`), generate a 5-minute pairing token and send `/pair <token>` to your Telegram bot. Forward a real Thai bank transfer slip photo to verify OCR staging, Mini-QR fingerprint dedupe, and approval.
2. **External AI Assistant (Claude Desktop / Cursor):** In `Settings -> API Keys`, create an entity-scoped `agent_mcp` key. The required `--org-id` / `--entity-id` are listed read-only by `bun apps/cli/src/index.ts orgs` from the repo checkout (the npm-published `zeroerp` bin exposes the subcommand only after the next publish); then connect via `bunx zeroerp mcp` (`stdio`) or `POST /mcp` (Streamable HTTP). Stage a real USD client invoice draft and approve it in the web app.
3. **Stripe / Wise Payouts:** Upload your monthly Stripe/Wise CSV export via `Reconciliation -> Import Statement` (`POST /api/v1/bank-accounts/:id/imports`) and settle open USD invoices against Wise payouts.

### 4. Daily & Weekly G1 Verification

Run the G1 audit check (pass `--entity <uuid>` to scope to your HotCode pre-incorporation entity, and `--backup` weekly to verify `pg_dump -Fc` / `pg_restore` Trial Balance parity):

```bash
bun run g1:check -- --entity <hotcode-entity-uuid>
bun run g1:check -- --entity <hotcode-entity-uuid> --backup
```

### 5. G1 Completion Criteria

Mark G1 complete when all four conditions hold across 30 consecutive calendar days:

- [ ] `G1 30-Day Window` reaches `>= 30` calendar days with active HotCode postings.
- [ ] `Human-Only Posting` is `100% human` (`nonHumanPostedEntries = 0`) and zero direct SQL edits were executed on accounting tables.
- [ ] `Ledger Verify` passes (`0.00` AR/AP variance, `0` missing blobs, `0` failed jobs) and weekly `--backup` verify passes.
- [ ] Every Cash/Bank book balance printed by `g1:check` matches your Thai bank and Wise statements to exact `0.00` variance.
