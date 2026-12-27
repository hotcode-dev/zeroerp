<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Separator } from "$lib/components/ui/separator";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import { Switch } from "$lib/components/ui/switch";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import SaveIcon from "@lucide/svelte/icons/save";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface ApprovalRuleRow {
    docType: "purchase_requisition" | "purchase_order";
    minAmountBase: string;
    maxAmountBase: string;
    requiredRole: "accountant" | "admin" | "owner";
  }

  let loading = $state(true);
  let savingSettings = $state(false);
  let savingRules = $state(false);

  let priceVariancePct = $state("0");
  let priceVarianceAbsBase = $state("0");
  let qtyVariancePct = $state("0");
  let maxOverReceiptPct = $state("0");
  let requireSod = $state(true);
  let budgetOverrunPolicy = $state<"warn" | "escalate">("warn");

  let rules = $state<ApprovalRuleRow[]>([]);

  async function load() {
    loading = true;
    try {
      const [sRes, rRes] = await Promise.all([
        apiFetch<{
          settings: {
            priceVariancePct: string;
            priceVarianceAbsBase: string;
            qtyVariancePct: string;
            maxOverReceiptPct: string;
            requireSod: boolean;
            budgetOverrunPolicy: "warn" | "escalate";
          };
        }>("/api/v1/procurement/settings"),
        apiFetch<{
          rules: Array<{
            doc_type: "purchase_requisition" | "purchase_order";
            min_amount_base: string;
            max_amount_base: string | null;
            required_role: "accountant" | "admin" | "owner";
          }>;
        }>("/api/v1/procurement/approval-rules"),
      ]);
      priceVariancePct = sRes.settings.priceVariancePct;
      priceVarianceAbsBase = sRes.settings.priceVarianceAbsBase;
      qtyVariancePct = sRes.settings.qtyVariancePct;
      maxOverReceiptPct = sRes.settings.maxOverReceiptPct;
      requireSod = sRes.settings.requireSod;
      budgetOverrunPolicy = sRes.settings.budgetOverrunPolicy;
      rules = rRes.rules.map((r) => ({
        docType: r.doc_type,
        minAmountBase: r.min_amount_base,
        maxAmountBase: r.max_amount_base ?? "",
        requiredRole: r.required_role,
      }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load procurement settings.");
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  async function saveSettings(e: SubmitEvent) {
    e.preventDefault();
    savingSettings = true;
    try {
      await apiFetch("/api/v1/procurement/settings", {
        method: "PUT",
        body: JSON.stringify({
          priceVariancePct: priceVariancePct.trim() || "0",
          priceVarianceAbsBase: priceVarianceAbsBase.trim() || "0",
          qtyVariancePct: qtyVariancePct.trim() || "0",
          maxOverReceiptPct: maxOverReceiptPct.trim() || "0",
          requireSod,
          budgetOverrunPolicy,
        }),
      });
      toast.success("Procurement settings saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      savingSettings = false;
    }
  }

  async function saveRules() {
    savingRules = true;
    try {
      await apiFetch("/api/v1/procurement/approval-rules", {
        method: "PUT",
        body: JSON.stringify({
          rules: rules.map((r) => ({
            docType: r.docType,
            minAmountBase: r.minAmountBase.trim() || "0",
            maxAmountBase: r.maxAmountBase.trim() ? r.maxAmountBase.trim() : null,
            requiredRole: r.requiredRole,
          })),
        }),
      });
      toast.success("Approval rules saved.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save approval rules.");
    } finally {
      savingRules = false;
    }
  }
</script>

{#if loading}
  <Skeleton class="h-64 w-full rounded-xl" />
{:else}
  <div class="flex flex-col gap-6">
    <Card.Root>
      <Card.Header>
        <Card.Title>Matching Tolerances & Spend Controls</Card.Title>
        <Card.Description>
          Configure 2-way / 3-way bill variance tolerances, over-receipt caps, Separation of Duties, and ext.budgets overrun behavior.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        <form class="flex flex-col gap-4" onsubmit={saveSettings}>
          <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field.Field>
              <Field.FieldLabel for="ps-price-pct">Price Variance (%)</Field.FieldLabel>
              <Input id="ps-price-pct" class="font-numeric" bind:value={priceVariancePct} />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="ps-price-abs">Price Variance (Base Amt)</Field.FieldLabel>
              <Input id="ps-price-abs" class="font-numeric" bind:value={priceVarianceAbsBase} />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="ps-qty-pct">Qty Variance (%)</Field.FieldLabel>
              <Input id="ps-qty-pct" class="font-numeric" bind:value={qtyVariancePct} />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="ps-over-rec">Max Over-Receipt (%)</Field.FieldLabel>
              <Input id="ps-over-rec" class="font-numeric" bind:value={maxOverReceiptPct} />
            </Field.Field>
          </div>

          <Separator />

          <div class="grid gap-4 sm:grid-cols-2">
            <label class="flex items-center gap-2.5 text-sm">
              <Switch bind:checked={requireSod} />
              <span>Enforce Separation of Duties (creator cannot self-approve, with solo-owner fallback)</span>
            </label>

            <Field.Field>
              <Field.FieldLabel for="ps-budget-policy">ext.budgets Overrun Policy</Field.FieldLabel>
              <Select.Root
                type="single"
                value={budgetOverrunPolicy}
                onValueChange={(v) => {
                  if (v === "warn" || v === "escalate") budgetOverrunPolicy = v;
                }}
              >
                <Select.Trigger id="ps-budget-policy" class="w-full">
                  {budgetOverrunPolicy === "escalate"
                    ? "Escalate Required Approval Role"
                    : "Warn Only"}
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="warn" label="Warn Only">Warn Only</Select.Item>
                  <Select.Item value="escalate" label="Escalate Required Approval Role">
                    Escalate Required Approval Role
                  </Select.Item>
                </Select.Content>
              </Select.Root>
            </Field.Field>
          </div>

          <div class="flex justify-end">
            <Button type="submit" size="sm" disabled={savingSettings}>
              {#if savingSettings}
                <Spinner data-icon="inline-start" />
                Saving…
              {:else}
                <SaveIcon data-icon="inline-start" />
                Save Controls
              {/if}
            </Button>
          </div>
        </form>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header class="flex flex-row items-center justify-between gap-2">
        <div>
          <Card.Title>Tiered Approval Brackets</Card.Title>
          <Card.Description>
            Map functional-currency spend brackets to minimum RBAC approval roles (accountant, admin, owner).
          </Card.Description>
        </div>
        <Button
          size="xs"
          variant="outline"
          onclick={() =>
            (rules = [
              ...rules,
              { docType: "purchase_order", minAmountBase: "0", maxAmountBase: "", requiredRole: "admin" },
            ])}
        >
          <PlusIcon data-icon="inline-start" />
          Add Bracket
        </Button>
      </Card.Header>
      <Card.Content class="flex flex-col gap-3">
        {#if rules.length === 0}
          <p class="text-muted-foreground text-xs">
            No custom brackets configured — defaulting to accountant+ for all PRs and POs.
          </p>
        {:else}
          {#each rules as rule, idx (idx)}
            <div class="bg-muted/30 grid items-center gap-2 rounded-lg border p-2.5 sm:grid-cols-12">
              <div class="sm:col-span-3">
                <Select.Root
                  type="single"
                  value={rule.docType}
                  onValueChange={(v) => {
                    if (v === "purchase_requisition" || v === "purchase_order") rule.docType = v;
                  }}
                >
                  <Select.Trigger class="h-8 w-full text-xs">
                    {rule.docType === "purchase_requisition" ? "Requisition (PR)" : "Purchase Order (PO)"}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="purchase_requisition" label="Requisition (PR)">
                      Requisition (PR)
                    </Select.Item>
                    <Select.Item value="purchase_order" label="Purchase Order (PO)">
                      Purchase Order (PO)
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
              </div>
              <div class="sm:col-span-3">
                <Input class="font-numeric h-8 text-xs" placeholder="Min Base Amt" bind:value={rule.minAmountBase} />
              </div>
              <div class="sm:col-span-3">
                <Input class="font-numeric h-8 text-xs" placeholder="Max Base Amt (blank = ∞)" bind:value={rule.maxAmountBase} />
              </div>
              <div class="sm:col-span-2">
                <Select.Root
                  type="single"
                  value={rule.requiredRole}
                  onValueChange={(v) => {
                    if (v === "accountant" || v === "admin" || v === "owner") rule.requiredRole = v;
                  }}
                >
                  <Select.Trigger class="h-8 w-full text-xs">{rule.requiredRole}</Select.Trigger>
                  <Select.Content>
                    <Select.Item value="accountant" label="accountant">accountant</Select.Item>
                    <Select.Item value="admin" label="admin">admin</Select.Item>
                    <Select.Item value="owner" label="owner">owner</Select.Item>
                  </Select.Content>
                </Select.Root>
              </div>
              <div class="flex justify-end sm:col-span-1">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onclick={() => (rules = rules.filter((_, i) => i !== idx))}
                >
                  <Trash2Icon class="size-3.5" />
                </Button>
              </div>
            </div>
          {/each}
        {/if}

        <div class="flex justify-end">
          <Button size="sm" disabled={savingRules} onclick={saveRules}>
            {#if savingRules}
              <Spinner data-icon="inline-start" />
              Saving…
            {:else}
              <SaveIcon data-icon="inline-start" />
              Save Approval Rules
            {/if}
          </Button>
        </div>
      </Card.Content>
    </Card.Root>
  </div>
{/if}
