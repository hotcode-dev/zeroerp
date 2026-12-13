<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Dialog from "$lib/components/ui/dialog";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import * as Table from "$lib/components/ui/table";
  import { Textarea } from "$lib/components/ui/textarea";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import type { Tier1Block, Tier1TableBlock, Tier1UiSchema } from "@zeroerp/contracts";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { toast } from "svelte-sonner";
  import { resolveTier1ModulePath } from "./tier1-path.ts";

  const {
    moduleId,
    schema,
  }: {
    moduleId: string;
    schema: Tier1UiSchema;
  } = $props();

  let blockData = $state<Record<string, unknown>>({});
  let blockLoading = $state<Record<string, boolean>>({});
  let blockErrors = $state<Record<string, string>>({});

  let activeCreateBlock = $state<Tier1TableBlock | null>(null);
  let formValues = $state<Record<string, string | boolean>>({});
  let formError = $state("");
  let submitting = $state(false);
  let deletingKey = $state<string | null>(null);

  function labelFor(en: string, local?: string): string {
    return workspace.locale === "th" && local ? local : en;
  }

  function formatCell(
    val: unknown,
    format: string | undefined,
    row?: Record<string, unknown>,
    currencyKey?: string,
  ): string {
    if (val === null || val === undefined || val === "") return "—";
    const str = String(val);
    if (format === "currency") {
      const ccy = currencyKey && row && row[currencyKey] ? String(row[currencyKey]) : "";
      return ccy ? `${str} ${ccy}` : str;
    }
    return str;
  }

  async function loadBlock(block: Tier1Block) {
    blockLoading[block.id] = true;
    blockErrors[block.id] = "";
    try {
      const path = resolveTier1ModulePath(moduleId, block.sourcePath);
      const data = await apiFetch<unknown>(path);
      blockData[block.id] = data;
    } catch (err) {
      blockErrors[block.id] = err instanceof Error ? err.message : workspace.t.common.error;
    } finally {
      blockLoading[block.id] = false;
    }
  }

  async function loadAllBlocks() {
    await Promise.all(schema.blocks.map((b) => loadBlock(b)));
  }

  $effect(() => {
    void workspace.selectedEntityId;
    void moduleId;
    void schema.id;
    void loadAllBlocks();
  });

  function openCreateDialog(block: Tier1TableBlock) {
    if (!block.createForm) return;
    const initial: Record<string, string | boolean> = {};
    for (const field of block.createForm.fields) {
      if (field.type === "boolean") {
        initial[field.name] = Boolean(field.defaultValue ?? false);
      } else {
        initial[field.name] =
          field.defaultValue !== undefined ? String(field.defaultValue) : "";
      }
    }
    formValues = initial;
    formError = "";
    activeCreateBlock = block;
  }

  async function submitCreateForm(event: SubmitEvent) {
    event.preventDefault();
    if (!activeCreateBlock?.createForm || submitting) return;
    submitting = true;
    formError = "";
    try {
      const payload: Record<string, unknown> = {};
      for (const field of activeCreateBlock.createForm.fields) {
        const raw = formValues[field.name];
        if (field.type === "boolean") {
          payload[field.name] = Boolean(raw);
        } else if (field.type === "integer") {
          const text = String(raw ?? "").trim();
          if (text !== "") payload[field.name] = Number.parseInt(text, 10);
        } else {
          const text = String(raw ?? "").trim();
          if (text !== "" || field.required) {
            payload[field.name] = text;
          }
        }
      }
      const path = resolveTier1ModulePath(moduleId, activeCreateBlock.createForm.submitPath);
      await apiFetch(path, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      activeCreateBlock = null;
      toast.success(workspace.t.common.create);
      await loadAllBlocks();
    } catch (err) {
      formError = err instanceof Error ? err.message : workspace.t.common.error;
    } finally {
      submitting = false;
    }
  }

  async function handleDeleteRow(block: Tier1TableBlock, row: Record<string, unknown>) {
    if (!block.deleteAction) return;
    const idKey = block.idKey ?? "id";
    const rowId = row[idKey];
    if (rowId === undefined || rowId === null) return;
    const confirmMsg = labelFor(block.deleteAction.confirmEn, block.deleteAction.confirmLocal);
    if (typeof window !== "undefined" && !window.confirm(confirmMsg)) return;

    const key = `${block.id}:${String(rowId)}`;
    deletingKey = key;
    try {
      const path = resolveTier1ModulePath(moduleId, block.deleteAction.pathTemplate, {
        id: String(rowId),
      });
      await apiFetch(path, { method: "DELETE" });
      toast.success(workspace.t.common.archive);
      await loadAllBlocks();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.common.error);
    } finally {
      deletingKey = null;
    }
  }
</script>

<div class="space-y-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div>
      <h1 class="text-2xl font-semibold tracking-tight">
        {labelFor(schema.titleEn, schema.titleLocal)}
      </h1>
      {#if schema.descriptionEn || schema.descriptionLocal}
        <p class="text-muted-foreground mt-1 text-sm">
          {labelFor(schema.descriptionEn ?? "", schema.descriptionLocal)}
        </p>
      {/if}
    </div>
    <Button variant="outline" size="sm" onclick={() => loadAllBlocks()}>
      <RefreshCwIcon class="mr-1.5 size-4" />
      {workspace.t.common.refresh}
    </Button>
  </div>

  {#each schema.blocks as block (block.id)}
    {#if block.type === "summary_cards"}
      {@const data = (blockData[block.id] ?? {}) as Record<string, unknown>}
      {#if blockErrors[block.id]}
        <Card.Root class="border-destructive/50">
          <Card.Content class="text-destructive py-4 text-sm">
            {blockErrors[block.id]}
          </Card.Content>
        </Card.Root>
      {:else}
        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {#each block.cards as card (card.key)}
            <Card.Root>
              <Card.Header class="pb-2">
                <Card.Description>
                  {labelFor(card.labelEn, card.labelLocal)}
                </Card.Description>
              </Card.Header>
              <Card.Content>
                {#if blockLoading[block.id]}
                  <Skeleton class="h-7 w-28" />
                {:else if card.format === "badge"}
                  <Badge variant="secondary">{formatCell(data[card.key], card.format)}</Badge>
                {:else}
                  <div class="font-numeric text-2xl font-semibold">
                    {formatCell(data[card.key], card.format, data, card.currencyKey)}
                  </div>
                {/if}
              </Card.Content>
            </Card.Root>
          {/each}
        </div>
      {/if}
    {:else if block.type === "table"}
      {@const payload = (blockData[block.id] ?? {}) as { items?: Record<string, unknown>[] }}
      {@const rows = Array.isArray(payload.items) ? payload.items : []}
      <Card.Root>
        <Card.Header class="flex flex-row items-center justify-between gap-2">
          <Card.Title class="text-base">
            {labelFor(block.titleEn, block.titleLocal)}
          </Card.Title>
          {#if block.createForm}
            <Button size="sm" onclick={() => openCreateDialog(block)}>
              <PlusIcon class="mr-1.5 size-4" />
              {labelFor(block.createForm.buttonLabelEn, block.createForm.buttonLabelLocal)}
            </Button>
          {/if}
        </Card.Header>
        <Card.Content>
          {#if blockErrors[block.id]}
            <p class="text-destructive py-3 text-sm">{blockErrors[block.id]}</p>
          {:else if blockLoading[block.id]}
            <div class="space-y-2">
              <Skeleton class="h-9 w-full" />
              <Skeleton class="h-9 w-full" />
            </div>
          {:else if rows.length === 0}
            <p class="text-muted-foreground py-8 text-center text-sm">
              {labelFor(
                block.emptyMessageEn ?? "No records found.",
                block.emptyMessageLocal,
              )}
            </p>
          {:else}
            <div class="overflow-x-auto">
              <Table.Root>
                <Table.Header>
                  <Table.Row>
                    {#each block.columns as col (col.key)}
                      <Table.Head class={col.align === "right" ? "text-right" : ""}>
                        {labelFor(col.labelEn, col.labelLocal)}
                      </Table.Head>
                    {/each}
                    {#if block.deleteAction}
                      <Table.Head class="w-16 text-right">{workspace.t.common.actions}</Table.Head>
                    {/if}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each rows as row, idx (String(row[block.idKey ?? "id"] ?? idx))}
                    <Table.Row>
                      {#each block.columns as col (col.key)}
                        <Table.Cell
                          class={col.align === "right" ? "font-numeric text-right" : ""}
                        >
                          {#if col.format === "badge"}
                            <Badge variant="outline">
                              {formatCell(row[col.key], col.format, row, col.currencyKey)}
                            </Badge>
                          {:else}
                            {formatCell(row[col.key], col.format, row, col.currencyKey)}
                          {/if}
                        </Table.Cell>
                      {/each}
                      {#if block.deleteAction}
                        {@const rowKey = `${block.id}:${String(row[block.idKey ?? "id"] ?? "")}`}
                        <Table.Cell class="text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={deletingKey === rowKey}
                            onclick={() => handleDeleteRow(block, row)}
                            aria-label={workspace.t.common.archive}
                          >
                            <Trash2Icon class="size-4" />
                          </Button>
                        </Table.Cell>
                      {/if}
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </div>
          {/if}
        </Card.Content>
      </Card.Root>
    {/if}
  {/each}
</div>

<Dialog.Root
  open={activeCreateBlock !== null}
  onOpenChange={(open) => {
    if (!open) activeCreateBlock = null;
  }}
>
  <Dialog.Content class="sm:max-w-md">
    {#if activeCreateBlock?.createForm}
      <Dialog.Header>
        <Dialog.Title>
          {labelFor(
            activeCreateBlock.createForm.titleEn,
            activeCreateBlock.createForm.titleLocal,
          )}
        </Dialog.Title>
      </Dialog.Header>
      <form class="space-y-4" onsubmit={submitCreateForm}>
        {#each activeCreateBlock.createForm.fields as field (field.name)}
          <div class="space-y-1.5">
            <Label for={`tier1-${field.name}`}>
              {labelFor(field.labelEn, field.labelLocal)}
              {#if field.required}
                <span class="text-destructive">*</span>
              {/if}
            </Label>
            {#if field.type === "textarea"}
              <Textarea
                id={`tier1-${field.name}`}
                required={Boolean(field.required)}
                placeholder={field.placeholder ?? ""}
                value={String(formValues[field.name] ?? "")}
                oninput={(e) => {
                  formValues[field.name] = e.currentTarget.value;
                }}
              />
            {:else if field.type === "select"}
              <select
                id={`tier1-${field.name}`}
                required={Boolean(field.required)}
                class="border-input bg-background flex h-9 w-full rounded-md border px-3 py-1 text-sm"
                value={String(formValues[field.name] ?? "")}
                onchange={(e) => {
                  formValues[field.name] = e.currentTarget.value;
                }}
              >
                {#each field.options ?? [] as opt (opt.value)}
                  <option value={opt.value}>{labelFor(opt.labelEn, opt.labelLocal)}</option>
                {/each}
              </select>
            {:else if field.type === "boolean"}
              <label class="flex items-center gap-2 text-sm">
                <input
                  id={`tier1-${field.name}`}
                  type="checkbox"
                  checked={Boolean(formValues[field.name])}
                  onchange={(e) => {
                    formValues[field.name] = e.currentTarget.checked;
                  }}
                />
                <span>{labelFor(field.labelEn, field.labelLocal)}</span>
              </label>
            {:else}
              <Input
                id={`tier1-${field.name}`}
                type={field.type === "date" ? "date" : field.type === "integer" ? "number" : "text"}
                required={Boolean(field.required)}
                placeholder={field.placeholder ?? ""}
                value={String(formValues[field.name] ?? "")}
                oninput={(e) => {
                  formValues[field.name] = e.currentTarget.value;
                }}
              />
            {/if}
          </div>
        {/each}

        {#if formError}
          <p class="text-destructive text-sm">{formError}</p>
        {/if}

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (activeCreateBlock = null)}>
            {workspace.t.common.cancel}
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? workspace.t.common.creating : workspace.t.common.create}
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
