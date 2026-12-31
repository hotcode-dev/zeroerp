import { OpenAPIHono, z } from "@hono/zod-openapi";
import { newUuidV7 } from "@zeroerp/contracts";
import type { McpConfirmationAction, McpConfirmationTargetKind } from "@zeroerp/contracts/server";
import { ProcurementDomainError, QuotationDomainError } from "@zeroerp/core";
import { type DbTx, runInOrgTx } from "@zeroerp/db";
import {
  ApprovalChallengeError,
  buildChallengeSnapshotInTx,
  DraftConflictError,
  parseJsonObject,
  type ZeroErpRuntime,
} from "@zeroerp/runtime";
import type { Context } from "hono";
import {
  type ApiEnv,
  getPrincipal,
  requireHuman,
  resolvePrincipalRbacRole,
  toHumanPostingActor,
} from "../middleware/auth.ts";
import { procurementDomainErrorResponse } from "../middleware/error-response.ts";
import { principalHasPermission } from "../services/auth.service.ts";

function getClientIp(c: { req: { header: (name: string) => string | undefined } }): string | null {
  const xff = c.req.header("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first.slice(0, 128);
  }
  const realIp = c.req.header("x-real-ip")?.trim();
  return realIp ? realIp.slice(0, 128) : null;
}

/**
 * Parses the `:id` path param of the approval-challenge routes. The
 * INVALID_CHALLENGE_ID 400 contract is defined once here; every handler
 * short-circuits with `response` when the id is not a UUID.
 */
function parseChallengeId(
  c: Context<ApiEnv>,
): { ok: true; id: string } | { ok: false; response: Response } {
  const parsed = z.string().uuid().safeParse(c.req.param("id"));
  if (!parsed.success) {
    return {
      ok: false,
      response: c.json(
        { code: "INVALID_CHALLENGE_ID", message: "Invalid approval challenge ID." },
        400,
      ),
    };
  }
  return { ok: true, id: parsed.data };
}

function requiredPermissionsForConfirm(
  targetKind: McpConfirmationTargetKind,
  action: McpConfirmationAction,
): readonly string[] {
  if (targetKind === "draft") return ["drafts:approve"];
  if (action === "convert_quotation") return ["documents:write", "drafts:write"];
  return ["documents:write"];
}

function requiredPermissionForRead(targetKind: McpConfirmationTargetKind): string {
  return targetKind === "draft" ? "drafts:read" : "documents:read";
}

function requiredPermissionForReject(targetKind: McpConfirmationTargetKind): string {
  return targetKind === "draft" ? "drafts:write" : "documents:write";
}

const ConfirmBodySchema = z.object({
  decisionNote: z.string().max(500).optional(),
  varianceOverrideReason: z.string().min(1).max(500).optional(),
});

const RejectBodySchema = z.object({
  decisionNote: z.string().max(500).optional(),
});

/**
 * The narrow row shape of `sys.mcp_approval_challenges` consumed by the
 * decision-recording helpers below. Structural, so any full Kysely row
 * (the FOR UPDATE-locked `locked` row or the preflight `ch` row) satisfies it.
 */
type ApprovalChallengeRow = {
  id: string;
  entity_id: string;
  target_id: string;
  action: string;
  initiated_by_actor: string;
  initiated_by_api_key_id: string | null;
  content_sha256: string;
};

/**
 * Writes a `sys.audit_log` row for MCP approval decisions (confirm/reject).
 * Shared by the two confirm branches and the reject route to keep the
 * audit metadata shape in one place.
 */
async function writeApprovalAuditLog(
  tx: DbTx,
  params: {
    orgId: string;
    actorId: string;
    action: "mcp_approval.accepted" | "mcp_approval.rejected";
    targetKind: string;
    traceId: string;
    challenge: ApprovalChallengeRow;
    approvedByName: string;
    decisionNote: string | null;
    decisionIp: string | null;
    decisionUserAgent: string | null;
    result?: Record<string, unknown>;
  },
): Promise<string> {
  const auditId = newUuidV7();
  await tx
    .insertInto("sys.audit_log")
    .values({
      id: auditId,
      org_id: params.orgId,
      entity_id: params.challenge.entity_id,
      actor_type: "human",
      actor_id: params.actorId,
      action: params.action,
      target_type: params.targetKind,
      target_id: params.challenge.target_id,
      trace_id: params.traceId,
      metadata_jsonb: JSON.stringify({
        challengeId: params.challenge.id,
        requestedAction: params.challenge.action,
        initiatedByActor: params.challenge.initiated_by_actor,
        initiatedByApiKeyId: params.challenge.initiated_by_api_key_id,
        contentSha256: params.challenge.content_sha256,
        approvedByName: params.approvedByName,
        decisionNote: params.decisionNote,
        decisionIp: params.decisionIp,
        decisionUserAgent: params.decisionUserAgent,
        result: params.result,
      }),
    })
    .execute();
  return auditId;
}

/**
 * Records an approval-challenge decision: updates the challenge row and writes
 * the paired `sys.audit_log` row via writeApprovalAuditLog. Shared by the two
 * confirm branches and the reject route so the decision/audit pair cannot drift
 * (a new decision field must land in both the UPDATE and the audit metadata).
 *
 * `requirePendingGuard` adds a DB-level `status = 'pending'` WHERE condition —
 * ONLY the multi-step confirm branch passes true (it does not hold a row lock;
 * the action ran in a prior transaction). The single-step confirm and reject
 * branches hold a FOR UPDATE row lock and check status in-memory, so they must
 * NOT gain the DB guard — preserving their exact concurrency semantics.
 *
 * Returns the ISO `decidedAt` and the `auditId`; each call site keeps its own
 * return-shape assembly ({ decidedAt, auditId, result } / { decidedAt, auditId }
 * / { decidedAt, approverName, auditId }).
 */
async function recordChallengeDecision(
  tx: DbTx,
  params: {
    orgId: string;
    actorId: string;
    status: "approved" | "rejected";
    requirePendingGuard: boolean;
    targetKind: string;
    traceId: string;
    challenge: ApprovalChallengeRow;
    approvedByName: string;
    decisionNote: string | null;
    decisionIp: string | null;
    decisionUserAgent: string | null;
    result?: Record<string, unknown>;
  },
): Promise<{ decidedAt: string; auditId: string }> {
  const decidedAt = new Date();
  let update = tx
    .updateTable("sys.mcp_approval_challenges")
    .set({
      status: params.status,
      approved_by_user_id: params.actorId,
      approved_by_name: params.approvedByName,
      decision_note: params.decisionNote,
      decision_ip: params.decisionIp,
      decision_user_agent: params.decisionUserAgent,
      ...(params.result !== undefined ? { result_jsonb: JSON.stringify(params.result) } : {}),
      decided_at: decidedAt,
    })
    .where("id", "=", params.challenge.id);
  if (params.requirePendingGuard) {
    update = update.where("status", "=", "pending");
  }
  await update.execute();

  const auditId = await writeApprovalAuditLog(tx, {
    orgId: params.orgId,
    actorId: params.actorId,
    action: params.status === "approved" ? "mcp_approval.accepted" : "mcp_approval.rejected",
    targetKind: params.targetKind,
    traceId: params.traceId,
    challenge: params.challenge,
    approvedByName: params.approvedByName,
    decisionNote: params.decisionNote,
    decisionIp: params.decisionIp,
    decisionUserAgent: params.decisionUserAgent,
    ...(params.result !== undefined ? { result: params.result } : {}),
  });

  return { decidedAt: decidedAt.toISOString(), auditId };
}

export function createApprovalRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  if (!runtime) return app;
  const db = runtime.db.db;

  app.onError((err, c) => {
    if (err instanceof ApprovalChallengeError) {
      return c.json({ code: err.code, message: err.message }, err.httpStatus);
    }
    if (err instanceof QuotationDomainError) {
      return c.json(
        { code: err.code, message: err.message },
        err.httpStatus as 400 | 403 | 404 | 422,
      );
    }
    if (err instanceof ProcurementDomainError) {
      return procurementDomainErrorResponse(err, c);
    }
    if (err instanceof DraftConflictError) {
      return c.json(err.conflict, 409);
    }
    throw err;
  });

  // Strictly human-authenticated: agent_mcp Bearer tokens are NEVER permitted here.
  app.use("*", requireHuman());

  app.get("/:id", async (c) => {
    const p = getPrincipal(c);
    const parsedId = parseChallengeId(c);
    if (!parsedId.ok) return parsedId.response;
    const challengeId = parsedId.id;

    const loaded = await runInOrgTx(db, p.orgId, async (tx) => {
      const ch = await tx
        .selectFrom("sys.mcp_approval_challenges")
        .selectAll()
        .where("id", "=", challengeId)
        .executeTakeFirst();
      if (!ch) return null;

      const entity = await tx
        .selectFrom("sys.entities")
        .select(["id", "legal_name", "functional_currency"])
        .where("id", "=", ch.entity_id)
        .executeTakeFirst();

      const targetKind = ch.target_kind as McpConfirmationTargetKind;
      const action = ch.action as McpConfirmationAction;

      let liveSnapshot: {
        contentSha256: string;
        expectedVersion: number | null;
        summary: Record<string, unknown>;
        detail: Record<string, unknown>;
      } | null = null;
      let targetError: string | null = null;
      try {
        liveSnapshot = await buildChallengeSnapshotInTx(tx, {
          entityId: ch.entity_id,
          targetKind,
          targetId: ch.target_id,
          action,
          quotationsSvc: runtime.quotations,
          procurementSvc: runtime.procurement,
          allowTerminalStateForView: true,
        });
      } catch (err) {
        targetError = err instanceof Error ? err.message : String(err);
      }

      return { ch, entity, liveSnapshot, targetError };
    });

    if (!loaded) {
      return c.json(
        { code: "APPROVAL_CHALLENGE_NOT_FOUND", message: "Confirmation link not found." },
        404,
      );
    }

    const { ch, entity, liveSnapshot, targetError } = loaded;
    const targetKind = ch.target_kind as McpConfirmationTargetKind;
    const action = ch.action as McpConfirmationAction;
    const readPerm = requiredPermissionForRead(targetKind);
    if (!principalHasPermission(p, readPerm, ch.entity_id)) {
      return c.json(
        {
          code: "FORBIDDEN_PERMISSION",
          message: `Permission '${readPerm}' is required to inspect this confirmation request.`,
        },
        403,
      );
    }

    const canConfirm = requiredPermissionsForConfirm(targetKind, action).every((perm) =>
      principalHasPermission(p, perm, ch.entity_id),
    );
    const expiresAtDate =
      ch.expires_at instanceof Date ? ch.expires_at : new Date(String(ch.expires_at));
    const isExpired = ch.status === "pending" && expiresAtDate.getTime() < Date.now();
    const effectiveStatus = isExpired ? "expired" : ch.status;

    const hashMatches =
      liveSnapshot !== null &&
      liveSnapshot.contentSha256 === ch.content_sha256 &&
      (ch.expected_version === null || liveSnapshot.expectedVersion === ch.expected_version);

    return c.json({
      challenge: {
        id: ch.id,
        entityId: ch.entity_id,
        entityLegalName: entity?.legal_name ?? null,
        entityCurrency: entity?.functional_currency ?? null,
        targetKind,
        targetId: ch.target_id,
        action,
        status: effectiveStatus,
        contentSha256: ch.content_sha256,
        expectedVersion: ch.expected_version,
        hashMatches,
        canConfirm,
        summary: parseJsonObject(ch.summary_jsonb),
        requestedNote: ch.requested_note,
        initiatedByActor: ch.initiated_by_actor,
        initiatedByApiKeyId: ch.initiated_by_api_key_id,
        approvedByUserId: ch.approved_by_user_id,
        approvedByName: ch.approved_by_name,
        decisionNote: ch.decision_note,
        result: ch.result_jsonb ? parseJsonObject(ch.result_jsonb) : null,
        expiresAt: expiresAtDate.toISOString(),
        decidedAt: ch.decided_at
          ? ch.decided_at instanceof Date
            ? ch.decided_at.toISOString()
            : String(ch.decided_at)
          : null,
        createdAt:
          ch.created_at instanceof Date ? ch.created_at.toISOString() : String(ch.created_at),
      },
      target: liveSnapshot?.detail ?? null,
      targetError,
    });
  });

  app.post("/:id/confirm", async (c) => {
    const p = getPrincipal(c);
    const parsedId = parseChallengeId(c);
    if (!parsedId.ok) return parsedId.response;
    const challengeId = parsedId.id;

    const raw = await c.req.json().catch(() => ({}));
    const body = ConfirmBodySchema.parse(raw);
    const decisionIp = getClientIp(c);
    const decisionUserAgent = c.req.header("user-agent")?.slice(0, 300) ?? null;
    const traceId = c.get("traceId") ?? newUuidV7();

    // Load challenge & human display name first to verify permissions & integrity.
    const preflight = await runInOrgTx(db, p.orgId, async (tx) => {
      const ch = await tx
        .selectFrom("sys.mcp_approval_challenges")
        .selectAll()
        .where("id", "=", challengeId)
        .executeTakeFirst();
      if (!ch) return null;

      const userRow = await tx
        .selectFrom("sys.users")
        .select(["display_name", "email"])
        .where("id", "=", p.userId)
        .executeTakeFirst();

      return {
        ch,
        approverName: userRow?.display_name || userRow?.email || p.userId,
      };
    });

    if (!preflight) {
      return c.json(
        { code: "APPROVAL_CHALLENGE_NOT_FOUND", message: "Confirmation link not found." },
        404,
      );
    }

    const { ch, approverName } = preflight;
    const targetKind = ch.target_kind as McpConfirmationTargetKind;
    const action = ch.action as McpConfirmationAction;

    for (const perm of requiredPermissionsForConfirm(targetKind, action)) {
      if (!principalHasPermission(p, perm, ch.entity_id)) {
        return c.json(
          {
            code: "FORBIDDEN_PERMISSION",
            message: `Permission '${perm}' is required to confirm this action.`,
          },
          403,
        );
      }
    }

    const expiresAtDate =
      ch.expires_at instanceof Date ? ch.expires_at : new Date(String(ch.expires_at));
    if (ch.status !== "pending") {
      return c.json(
        {
          code: "CHALLENGE_ALREADY_DECIDED",
          message: `This confirmation link was already ${ch.status}.`,
        },
        409,
      );
    }
    if (expiresAtDate.getTime() < Date.now()) {
      await runInOrgTx(db, p.orgId, async (tx) => {
        await tx
          .updateTable("sys.mcp_approval_challenges")
          .set({ status: "expired" })
          .where("id", "=", ch.id)
          .where("status", "=", "pending")
          .execute();
      });
      return c.json(
        {
          code: "CHALLENGE_EXPIRED",
          message:
            "This confirmation link has expired. Open the in-app Assistant (/assistant) to generate a new one.",
        },
        410,
      );
    }

    // Actions that run inside a single DB transaction (quotations send/accept, PO approve)
    if (action === "send_quotation" || action === "accept_quotation" || action === "approve_po") {
      const outcome = await runInOrgTx(db, p.orgId, async (tx) => {
        const locked = await tx
          .selectFrom("sys.mcp_approval_challenges")
          .selectAll()
          .where("id", "=", ch.id)
          .forUpdate()
          .executeTakeFirstOrThrow();

        if (locked.status !== "pending") {
          throw new ApprovalChallengeError(
            "CHALLENGE_ALREADY_DECIDED",
            `This confirmation link was already ${locked.status}.`,
            409,
          );
        }

        const live = await buildChallengeSnapshotInTx(tx, {
          entityId: locked.entity_id,
          targetKind,
          targetId: locked.target_id,
          action,
          quotationsSvc: runtime.quotations,
          procurementSvc: runtime.procurement,
        });

        if (live.contentSha256 !== locked.content_sha256) {
          throw new ApprovalChallengeError(
            "APPROVAL_CONTENT_CHANGED",
            "The document was modified after this confirmation link was generated. Ask the in-app Assistant (/assistant) for a fresh confirmation link.",
            409,
          );
        }

        let result: Record<string, unknown>;
        if (action === "send_quotation" || action === "accept_quotation") {
          const toStatus = action === "send_quotation" ? "sent" : "accepted";
          const res = await runtime.quotations.transitionStatus(tx, {
            entityId: locked.entity_id,
            quotationId: locked.target_id,
            toStatus,
          });
          const quotationNumber = String(live.summary.docNumber ?? "quotation");
          result = {
            status: res.status,
            quotationId: locked.target_id,
            quotationNumber,
            docNumber: quotationNumber,
            pdfUrl: `/api/v1/quotations/${locked.target_id}/pdf`,
            pdfFilename: `${quotationNumber}.pdf`,
            viewUrl: "/quotations",
          };
        } else {
          const res = await runtime.procurement.approvePurchaseOrder(tx, {
            orgId: p.orgId,
            entityId: locked.entity_id,
            poId: locked.target_id,
            approverUserId: p.userId,
            approverRole: resolvePrincipalRbacRole(p, locked.entity_id),
          });
          const poNumber = String(live.summary.docNumber ?? "purchase-order");
          result = {
            status: res.status,
            poId: locked.target_id,
            poNumber,
            docNumber: poNumber,
            pdfUrl: `/api/v1/procurement/purchase-orders/${locked.target_id}/pdf`,
            pdfFilename: `${poNumber}.pdf`,
            viewUrl: "/procurement/purchase-orders",
          };
        }

        const { decidedAt, auditId } = await recordChallengeDecision(tx, {
          orgId: p.orgId,
          actorId: p.userId,
          status: "approved",
          requirePendingGuard: false,
          targetKind,
          traceId,
          challenge: locked,
          approvedByName: approverName,
          decisionNote: body.decisionNote?.trim() || null,
          decisionIp,
          decisionUserAgent,
          result,
        });

        return { decidedAt, auditId, result };
      });

      return c.json({
        challengeId: ch.id,
        status: "approved" as const,
        approvedByUserId: p.userId,
        approvedByName: approverName,
        decidedAt: outcome.decidedAt,
        auditLogId: outcome.auditId,
        result: outcome.result,
      });
    }

    // Actions with multi-step services (`approve_draft`, `convert_quotation`)
    // Re-verify live hash before executing.
    await runInOrgTx(db, p.orgId, async (tx) => {
      const live = await buildChallengeSnapshotInTx(tx, {
        entityId: ch.entity_id,
        targetKind,
        targetId: ch.target_id,
        action,
        quotationsSvc: runtime.quotations,
        procurementSvc: runtime.procurement,
      });
      if (
        live.contentSha256 !== ch.content_sha256 ||
        (ch.expected_version !== null && live.expectedVersion !== ch.expected_version)
      ) {
        throw new ApprovalChallengeError(
          "APPROVAL_CONTENT_CHANGED",
          "The draft was modified after this confirmation link was generated. Ask the in-app Assistant (/assistant) for a fresh confirmation link.",
          409,
        );
      }
    });

    let result: Record<string, unknown>;
    if (action === "approve_draft") {
      const posted = await runtime.orchestrator.approveAndPostDraft({
        orgId: p.orgId,
        entityId: ch.entity_id,
        draftId: ch.target_id,
        expectedVersion: ch.expected_version ?? 1,
        contentSha256OrPrefix: ch.content_sha256,
        actor: toHumanPostingActor(p),
        approverRole: resolvePrincipalRbacRole(p, ch.entity_id),
        ...(body.varianceOverrideReason
          ? { varianceOverrideReason: body.varianceOverrideReason }
          : {}),
        correlationId: traceId,
        idempotencyKey: `mcp-approval:${ch.id}`,
      });
      result = {
        status: "posted",
        journalEntryId: posted.journalEntryId,
        ...(posted.documentId ? { documentId: posted.documentId } : {}),
        ...(posted.docNumber ? { docNumber: posted.docNumber } : {}),
        ...(posted.paymentId ? { paymentId: posted.paymentId } : {}),
        viewUrl: "/documents",
      };
    } else {
      // convert_quotation
      const { quotationNumber, payload } = await runInOrgTx(db, p.orgId, (tx) =>
        runtime.quotations.resolveInvoiceDraftPayload(tx, {
          entityId: ch.entity_id,
          quotationId: ch.target_id,
        }),
      );
      const draft = await runtime.drafts.createDraft(db, {
        orgId: p.orgId,
        entityId: ch.entity_id,
        moduleId: "core.invoicing",
        kind: "core.invoice",
        payload,
        sourceActor: "human",
        actorId: p.userId,
        sourceChannel: "web",
        idempotencyKey: `quotation.convert:${ch.target_id}`,
      });
      await runInOrgTx(db, p.orgId, (tx) =>
        runtime.quotations.markConvertedToDraft(tx, {
          entityId: ch.entity_id,
          quotationId: ch.target_id,
          draftId: draft.id,
        }),
      );
      result = {
        status: "converted",
        quotationId: ch.target_id,
        quotationNumber,
        docNumber: quotationNumber,
        draftId: draft.id,
        viewUrl: `/drafts/${draft.id}`,
      };
    }

    const recorded = await runInOrgTx(db, p.orgId, async (tx) => {
      const { decidedAt, auditId } = await recordChallengeDecision(tx, {
        orgId: p.orgId,
        actorId: p.userId,
        status: "approved",
        requirePendingGuard: true,
        targetKind,
        traceId,
        challenge: ch,
        approvedByName: approverName,
        decisionNote: body.decisionNote?.trim() || null,
        decisionIp,
        decisionUserAgent,
        result,
      });

      return { decidedAt, auditId };
    });

    return c.json({
      challengeId: ch.id,
      status: "approved" as const,
      approvedByUserId: p.userId,
      approvedByName: approverName,
      decidedAt: recorded.decidedAt,
      auditLogId: recorded.auditId,
      result,
    });
  });

  app.post("/:id/reject", async (c) => {
    const p = getPrincipal(c);
    const parsedId = parseChallengeId(c);
    if (!parsedId.ok) return parsedId.response;
    const challengeId = parsedId.id;

    const raw = await c.req.json().catch(() => ({}));
    const body = RejectBodySchema.parse(raw);
    const decisionIp = getClientIp(c);
    const decisionUserAgent = c.req.header("user-agent")?.slice(0, 300) ?? null;
    const traceId = c.get("traceId") ?? newUuidV7();

    const outcome = await runInOrgTx(db, p.orgId, async (tx) => {
      const ch = await tx
        .selectFrom("sys.mcp_approval_challenges")
        .selectAll()
        .where("id", "=", challengeId)
        .forUpdate()
        .executeTakeFirst();
      if (!ch) return null;

      const targetKind = ch.target_kind as McpConfirmationTargetKind;
      const rejectPerm = requiredPermissionForReject(targetKind);
      if (!principalHasPermission(p, rejectPerm, ch.entity_id)) {
        throw new ApprovalChallengeError(
          "FORBIDDEN_PERMISSION",
          `Permission '${rejectPerm}' is required to reject this confirmation request.`,
          403,
        );
      }

      if (ch.status !== "pending") {
        throw new ApprovalChallengeError(
          "CHALLENGE_ALREADY_DECIDED",
          `This confirmation link was already ${ch.status}.`,
          409,
        );
      }

      const userRow = await tx
        .selectFrom("sys.users")
        .select(["display_name", "email"])
        .where("id", "=", p.userId)
        .executeTakeFirst();
      const approverName = userRow?.display_name || userRow?.email || p.userId;

      const { decidedAt, auditId } = await recordChallengeDecision(tx, {
        orgId: p.orgId,
        actorId: p.userId,
        status: "rejected",
        requirePendingGuard: false,
        targetKind,
        traceId,
        challenge: ch,
        approvedByName: approverName,
        decisionNote: body.decisionNote?.trim() || null,
        decisionIp,
        decisionUserAgent,
      });

      return { decidedAt, approverName, auditId };
    });

    if (!outcome) {
      return c.json(
        { code: "APPROVAL_CHALLENGE_NOT_FOUND", message: "Confirmation link not found." },
        404,
      );
    }

    return c.json({
      challengeId,
      status: "rejected" as const,
      approvedByUserId: p.userId,
      approvedByName: outcome.approverName,
      decidedAt: outcome.decidedAt,
      auditLogId: outcome.auditId,
    });
  });

  return app;
}
