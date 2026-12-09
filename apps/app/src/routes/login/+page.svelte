<script lang="ts">
  import { goto } from "$app/navigation";
  import { apiFetch, setActiveEntityId } from "#lib/api/client.ts";
  import type { Locale, ViewMode } from "#lib/i18n/index.ts";
  import ZeroLogo from "$lib/components/ZeroLogo.svelte";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import { Separator } from "$lib/components/ui/separator";
  import { Spinner } from "$lib/components/ui/spinner";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import DatabaseIcon from "@lucide/svelte/icons/database";
  import FileCheck2Icon from "@lucide/svelte/icons/file-check-2";
  import LockIcon from "@lucide/svelte/icons/lock";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import { toast } from "svelte-sonner";

  let email = $state("founder@zeroerp.local");
  let password = $state("zeroerp-demo-password");
  let errorMsg = $state("");
  let submitting = $state(false);

  async function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    errorMsg = "";
    submitting = true;
    try {
      const res = await apiFetch<{
        user?: { email: string };
        locale?: Locale;
        defaultView?: ViewMode;
        entities: Array<{ id: string; legalName?: string; functionalCurrency?: string }>;
      }>("/api/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password, surface: "web_cookie" }),
      });
      if (res.entities[0]) {
        setActiveEntityId(res.entities[0].id);
      }
      if (res.user) {
        workspace.hydrate({
          user: res.user,
          locale: res.locale ?? "en",
          defaultView: res.defaultView ?? "founder",
          entities: res.entities.map((ent) => ({
            id: ent.id,
            legalName: ent.legalName ?? "Primary Entity",
            functionalCurrency: ent.functionalCurrency ?? "THB",
          })),
        });
      }
      toast.success("Signed in to ZeroERP.");
      await goto("/inbox");
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Sign-in failed.";
    } finally {
      submitting = false;
    }
  }
</script>

<svelte:head>
  <title>Sign In · ZeroERP</title>
</svelte:head>

<div class="grid min-h-screen lg:grid-cols-2">
  <!-- Brand / Architecture Panel -->
  <section
    class="bg-card hidden flex-col justify-between border-r p-10 lg:flex"
    aria-label="ZeroERP overview"
  >
    <div class="flex items-center gap-3">
      <ZeroLogo class="size-9" />
      <div class="flex flex-col">
        <span class="text-base font-semibold tracking-tight">ZeroERP</span>
        <span class="text-muted-foreground text-xs">Open-Source Accounting Kernel</span>
      </div>
    </div>

    <div class="flex max-w-md flex-col gap-6">
      <div class="flex flex-col gap-3">
        <h1 class="text-3xl font-semibold tracking-tight">
          Human-verified accounting with database-enforced invariants.
        </h1>
        <p class="text-muted-foreground text-sm leading-relaxed">
          AI and chat channels stage operational drafts. Only authenticated humans approve and post
          balanced debits and credits into immutable fiscal periods.
        </p>
        <Badge variant="outline" class="mt-1 w-fit gap-2">
          <DatabaseIcon class="text-primary size-3" />
          PostgreSQL 19 · Append-Only Double-Entry Ledger
        </Badge>
      </div>

      <Separator />

      <dl class="flex flex-col gap-4 text-sm">
        <div class="flex items-start gap-3">
          <div class="bg-primary/10 text-primary mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md">
            <ShieldCheckIcon class="size-4" />
          </div>
          <div class="flex flex-col gap-0.5">
            <dt class="font-medium">Dual Founder &amp; CPA Perspectives</dt>
            <dd class="text-muted-foreground text-xs">
              Plain-English operational cards for founders, full account codes and journal audit trails for CPAs.
            </dd>
          </div>
        </div>

        <div class="flex items-start gap-3">
          <div class="bg-primary/10 text-primary mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md">
            <FileCheck2Icon class="size-4" />
          </div>
          <div class="flex flex-col gap-0.5">
            <dt class="font-medium">Thai Statutory Tax Parity</dt>
            <dd class="text-muted-foreground text-xs">
              Effective-dated VAT 7%, WHT (ภ.ง.ด. 3/53), ภ.พ. 30 / ภ.พ. 36 exports, and English/Thai locale support.
            </dd>
          </div>
        </div>

        <div class="flex items-start gap-3">
          <div class="bg-primary/10 text-primary mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md">
            <LockIcon class="size-4" />
          </div>
          <div class="flex flex-col gap-0.5">
            <dt class="font-medium">Row-Level Security &amp; Auditability</dt>
            <dd class="text-muted-foreground text-xs">
              Every correction posts an offsetting reversal entry with deterministic SHA-256 Trial Balance digests.
            </dd>
          </div>
        </div>
      </dl>
    </div>

    <p class="text-muted-foreground text-xs">
      Apache 2.0 · Self-hosted or cloud-ready ERP by HotCode
    </p>
  </section>

  <!-- Sign-In Form Column -->
  <section class="flex flex-col items-center justify-center p-6 sm:p-10">
    <div class="flex w-full max-w-sm flex-col gap-6">
      <div class="flex items-center gap-3 lg:hidden">
        <ZeroLogo class="size-9" />
        <div class="flex flex-col">
          <span class="text-base font-semibold tracking-tight">ZeroERP</span>
          <span class="text-muted-foreground text-xs">Double-Entry Ledger Workspace</span>
        </div>
      </div>

      <Card.Root>
        <Card.Header>
          <Card.Title class="text-xl tracking-tight">Sign in to ZeroERP</Card.Title>
          <Card.Description>
            Enter your workspace credentials to access the approval inbox and ledger.
          </Card.Description>
        </Card.Header>

        <Card.Content class="flex flex-col gap-4">
          {#if errorMsg}
            <Alert.Root variant="destructive">
              <AlertCircleIcon />
              <Alert.Title>Authentication failed</Alert.Title>
              <Alert.Description>{errorMsg}</Alert.Description>
            </Alert.Root>
          {/if}

          <form onsubmit={onSubmit} class="flex flex-col gap-4">
            <Field.FieldGroup>
              <Field.Field>
                <Field.FieldLabel for="login-email">Work Email</Field.FieldLabel>
                <Input
                  id="login-email"
                  name="email"
                  type="email"
                  autocomplete="email"
                  spellcheck={false}
                  bind:value={email}
                  required
                  placeholder="founder@zeroerp.local"
                />
              </Field.Field>

              <Field.Field>
                <Field.FieldLabel for="login-password">Password</Field.FieldLabel>
                <Input
                  id="login-password"
                  name="password"
                  type="password"
                  autocomplete="current-password"
                  bind:value={password}
                  required
                />
              </Field.Field>
            </Field.FieldGroup>

            <Button type="submit" disabled={submitting} size="lg" class="w-full">
              {#if submitting}
                <Spinner data-icon="inline-start" />
                Signing in…
              {:else}
                Sign In
                <ArrowRightIcon data-icon="inline-end" />
              {/if}
            </Button>
          </form>
        </Card.Content>

        <Card.Footer class="border-t pt-4">
          <p class="text-muted-foreground text-xs">
            Local demo credentials are pre-filled for quick evaluation.
          </p>
        </Card.Footer>
      </Card.Root>
    </div>
  </section>
</div>
