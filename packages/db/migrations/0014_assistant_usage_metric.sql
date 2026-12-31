-- ZeroERP: Built-In AI Assistant Increment 1 — assistant_chat Usage Metric
-- The sys.org_usage_ledger metric CHECK shipped inline (and unnamed) in 0002, so PostgreSQL
-- auto-named it `org_usage_ledger_metric_check`. Forward-only practice: never edit a shipped
-- migration — drop and re-add the constraint here with the assistant-chat turn metric,
-- mirroring the UsageQuotaPort metric union (packages/contracts/src/ports.ts).

ALTER TABLE sys.org_usage_ledger DROP CONSTRAINT org_usage_ledger_metric_check;

ALTER TABLE sys.org_usage_ledger
  ADD CONSTRAINT org_usage_ledger_metric_check
  CHECK (metric IN ('vision_extract', 'vision_escalate', 'pdf_render', 'assistant_chat'));