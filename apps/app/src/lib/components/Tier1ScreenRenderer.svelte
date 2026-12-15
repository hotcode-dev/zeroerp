<script lang="ts">
  import { apiDownload, apiFetch } from "#lib/api/client.ts";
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
  import type {
    Tier1Block,
    Tier1Field,
    Tier1FormBlock,
    Tier1RowAction,
    Tier1TableBlock,
    Tier1UiSchema,
  } from "@zeroerp/contracts";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import UploadIcon from "@lucide/svelte/icons/upload";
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

  // Dynamic select options keyed by optionsSourcePath
  type FieldOption = { value: string; labelEn: string; labelLocal?: string };
  let dynamicFieldOptions = $state<Record<string, FieldOption[]>>({});

  // Create-dialog state
  let activeCreateBlock = $state<Tier1TableBlock | null>(null);
  let formValues = $state<Record<string, string | boolean>>({});
  let formError = $state("");
  let submitting = $state(false);
  let uploadingField = $state<string | null>(null);

  // Singleton form-block state (keyed by block.id)
  let singletonFormValues = $state<Record<string, Record<string, string | boolean>>>({});
  let singletonFormSaving = $state<Record<string, boolean>>({});
  let singletonFormErrors = $state<Record<string, string>>({});

  // Row-action & delete state
  let deletingKey = $state<string | null>(null);
  let runningActionKey = $state<string | null>(null);
  let activePromptAction = $state<{
    block: Tier1TableBlock;
    action: Tier1RowAction;
    row: Record<string, unknown>;
  } | null>(null);
  let promptValue = $state("");
  let promptError = $state("");
  let promptSubmitting = $state(false);

  function labelFor(en: string, local?: string): string {
    return workspace.locale !== "en" && local ? local : en;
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

  function buildInitialFieldValues(
    fields: readonly Tier1Field[],
    source?: Record<string, unknown>,
  ): Record<string, string | boolean> {
    const initial: Record<string, string | boolean> = {};
    for (const field of fields) {
      const val = source?.[field.name];
      if (field.type === "boolean") {
        initial[field.name] = Boolean(val ?? field.defaultValue ?? false);
      } else if (val !== undefined && val !== null) {
        initial[field.name] = String(val);
      } else {
        initial[field.name] = field.defaultValue !== undefined ? String(field.defaultValue) : "";
      }
    }
    return initial;
  }

  function serializeFieldsPayload(
    fields: readonly Tier1Field[],
    values: Record<string, string | boolean>,
  ): Record<string, unknown> {
    const payload: Record<string, unknown> = {};
    for (const field of fields) {
      if (field.readOnly) continue;
      const raw = values[field.name];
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
    return payload;
  }

  function optionsForField(field: Tier1Field): FieldOption[] {
    const staticOpts = field.options ?? [];
    const dynamicOpts = field.optionsSourcePath
      ? (dynamicFieldOptions[field.optionsSourcePath] ?? [])
      : [];
    if (dynamicOpts.length === 0) return staticOpts;
    const seen = new Set(staticOpts.map((o) => o.value));
    return [...staticOpts, ...dynamicOpts.filter((o) => !seen.has(o.value))];
  }

  async function loadDynamicOptionsForFields(fields: readonly Tier1Field[]) {
    const paths = new Set<string>();
    for (const field of fields) {
      if (field.type === "select" && field.optionsSourcePath) {
        paths.add(field.optionsSourcePath);
      }
    }
    await Promise.all(
      [...paths].map(async (sourcePath) => {
        try {
          const path = resolveTier1ModulePath(moduleId, sourcePath);
          const data = await apiFetch<{ items?: FieldOption[] }>(path);
          dynamicFieldOptions[sourcePath] = Array.isArray(data?.items) ? data.items : [];
        } catch {
          dynamicFieldOptions[sourcePath] = [];
        }
      }),
    );
  }

  async function loadBlock(block: Tier1Block) {
    blockLoading[block.id] = true;
    blockErrors[block.id] = "";
    try {
      const path = resolveTier1ModulePath(moduleId, block.sourcePath);
      const data = await apiFetch<unknown>(path);
      blockData[block.id] = data;
      if (block.type === "form") {
        const record =
          data && typeof data === "object" ? (data as Record<string, unknown>) : undefined;
        singletonFormValues[block.id] = buildInitialFieldValues(block.fields, record);
        void loadDynamicOptionsForFields(block.fields);
      }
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
    formValues = buildInitialFieldValues(block.createForm.fields);
    formError = "";
    activeCreateBlock = block;
    void loadDynamicOptionsForFields(block.createForm.fields);
  }

  async function handleFileUpload(
    field: Tier1Field,
    file: File | undefined,
    onSuccess: (sha256: string) => void,
    onError: (message: string) => void,
  ) {
    if (!file) return;
    const fieldKey = `${field.name}:${field.uploadPath ?? "/receipts"}`;
    uploadingField = fieldKey;
    onError("");
    try {
      const formData = new FormData();
      formData.append("file", file);
      const path = resolveTier1ModulePath(moduleId, field.uploadPath ?? "/receipts");
      const res = await apiFetch<{ sha256: string }>(path, {
        method: "POST",
        body: formData,
      });
      onSuccess(res.sha256);
      toast.success(labelFor("File uploaded", "อัปโหลดไฟล์สำเร็จ"));
    } catch (err) {
      onError(err instanceof Error ? err.message : workspace.t.common.error);
    } finally {
      uploadingField = null;
    }
  }

  async function submitCreateForm(event: SubmitEvent) {
    event.preventDefault();
    if (!activeCreateBlock?.createForm || submitting) return;
    submitting = true;
    formError = "";
    try {
      const payload = serializeFieldsPayload(activeCreateBlock.createForm.fields, formValues);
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

  async function submitSingletonForm(event: SubmitEvent, block: Tier1FormBlock) {
    event.preventDefault();
    if (singletonFormSaving[block.id]) return;
    singletonFormSaving[block.id] = true;
    singletonFormErrors[block.id] = "";
    try {
      const values = singletonFormValues[block.id] ?? {};
      const payload = serializeFieldsPayload(block.fields, values);
      const path = resolveTier1ModulePath(moduleId, block.submitPath);
      await apiFetch(path, {
        method: block.method ?? "PUT",
        body: JSON.stringify(payload),
      });
      toast.success(labelFor("Saved", "บันทึกแล้ว"));
      await loadAllBlocks();
    } catch (err) {
      singletonFormErrors[block.id] =
        err instanceof Error ? err.message : workspace.t.common.error;
    } finally {
      singletonFormSaving[block.id] = false;
    }
  }

  function isRowActionVisible(action: Tier1RowAction, row: Record<string, unknown>): boolean {
    if (!action.visibleWhen) return true;
    return row[action.visibleWhen.field] === action.visibleWhen.equals;
  }

  async function executeRowAction(
    block: Tier1TableBlock,
    action: Tier1RowAction,
    row: Record<string, unknown>,
    body?: Record<string, unknown>,
  ) {
    const idKey = block.idKey ?? "id";
    const rowId = row[idKey];
    if (rowId === undefined || rowId === null) return;

    const key = `${block.id}:${action.id}:${String(rowId)}`;
    runningActionKey = key;
    try {
      const pathParams: Record<string, string> = {
        id: String(rowId),
        [idKey]: String(rowId),
      };
      for (const [k, v] of Object.entries(row)) {
        if (typeof v === "string" || typeof v === "number") {
          pathParams[k] = String(v);
        }
      }
      const path = resolveTier1ModulePath(moduleId, action.pathTemplate, pathParams);
      if (action.method === "GET" && action.download) {
        const fallbackName = `${action.id}-${String(rowId)}`;
        await apiDownload(path, fallbackName);
        toast.success(labelFor(action.labelEn, action.labelLocal));
      } else {
        await apiFetch(path, {
          method: action.method,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        toast.success(labelFor(action.labelEn, action.labelLocal));
        await loadAllBlocks();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.common.error);
    } finally {
      runningActionKey = null;
    }
  }

  function handleRowActionClick(
    block: Tier1TableBlock,
    action: Tier1RowAction,
    row: Record<string, unknown>,
  ) {
    if (action.promptField) {
      promptValue = "";
      promptError = "";
      activePromptAction = { block, action, row };
      return;
    }
    if (action.confirmEn) {
      const confirmMsg = labelFor(action.confirmEn, action.confirmLocal);
      if (typeof window !== "undefined" && !window.confirm(confirmMsg)) return;
    }
    void executeRowAction(block, action, row);
  }

  async function submitPromptAction(event: SubmitEvent) {
    event.preventDefault();
    if (!activePromptAction?.action.promptField || promptSubmitting) return;
    const { block, action, row } = activePromptAction;
    const field = action.promptField;
    const trimmed = promptValue.trim();
    if (field.required && trimmed === "") {
      promptError = labelFor("This field is required.", "กรุณากรอกข้อมูล");
      return;
    }
    promptSubmitting = true;
    promptError = "";
    try {
      await executeRowAction(block, action, row, { [field.name]: trimmed });
      activePromptAction = null;
    } catch (err) {
      promptError = err instanceof Error ? err.message : workspace.t.common.error;
    } finally {
      promptSubmitting = false;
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
    <Button
      id="tier1-refresh-btn"
      data-testid="tier1-refresh-btn"
      variant="outline"
      size="sm"
      onclick={() => loadAllBlocks()}
    >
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
    {:else if block.type === "form"}
      {@const values = singletonFormValues[block.id] ?? {}}
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">
            {labelFor(block.titleEn, block.titleLocal)}
          </Card.Title>
          {#if block.descriptionEn || block.descriptionLocal}
            <Card.Description>
              {labelFor(block.descriptionEn ?? "", block.descriptionLocal)}
            </Card.Description>
          {/if}
        </Card.Header>
        <Card.Content>
          {#if blockErrors[block.id]}
            <p class="text-destructive py-3 text-sm">{blockErrors[block.id]}</p>
          {:else if blockLoading[block.id]}
            <div class="space-y-3">
              <Skeleton class="h-9 w-full" />
              <Skeleton class="h-9 w-full" />
              <Skeleton class="h-9 w-1/2" />
            </div>
          {:else}
            <form class="space-y-4" onsubmit={(e) => submitSingletonForm(e, block)}>
              <div class="grid gap-4 sm:grid-cols-2">
                {#each block.fields as field (field.name)}
                  <div class={field.type === "textarea" ? "space-y-1.5 sm:col-span-2" : "space-y-1.5"}>
                    <Label for={`tier1-form-${block.id}-${field.name}`}>
                      {labelFor(field.labelEn, field.labelLocal)}
                      {#if field.required && !field.readOnly}
                        <span class="text-destructive">*</span>
                      {/if}
                    </Label>
                    {#if field.type === "textarea"}
                      <Textarea
                        id={`tier1-form-${block.id}-${field.name}`}
                        required={Boolean(field.required)}
                        disabled={Boolean(field.readOnly)}
                        placeholder={field.placeholder ?? ""}
                        value={String(values[field.name] ?? "")}
                        oninput={(e) => {
                          singletonFormValues[block.id] = {
                            ...values,
                            [field.name]: e.currentTarget.value,
                          };
                        }}
                      />
                    {:else if field.type === "select"}
                      <select
                        id={`tier1-form-${block.id}-${field.name}`}
                        required={Boolean(field.required)}
                        disabled={Boolean(field.readOnly)}
                        class="border-input bg-background flex h-9 w-full rounded-md border px-3 py-1 text-sm disabled:opacity-60"
                        value={String(values[field.name] ?? "")}
                        onchange={(e) => {
                          singletonFormValues[block.id] = {
                            ...values,
                            [field.name]: e.currentTarget.value,
                          };
                        }}
                      >
                        {#each optionsForField(field) as opt (opt.value)}
                          <option value={opt.value}>{labelFor(opt.labelEn, opt.labelLocal)}</option>
                        {/each}
                      </select>
                    {:else if field.type === "boolean"}
                      <label class="flex items-center gap-2 text-sm">
                        <input
                          id={`tier1-form-${block.id}-${field.name}`}
                          type="checkbox"
                          disabled={Boolean(field.readOnly)}
                          checked={Boolean(values[field.name])}
                          onchange={(e) => {
                            singletonFormValues[block.id] = {
                              ...values,
                              [field.name]: e.currentTarget.checked,
                            };
                          }}
                        />
                        <span>{labelFor(field.labelEn, field.labelLocal)}</span>
                      </label>
                    {:else if field.type === "file_attachment"}
                      {@const currentSha = String(values[field.name] ?? "")}
                      {@const fieldKey = `${field.name}:${field.uploadPath ?? "/receipts"}`}
                      <div class="space-y-2">
                        <Input
                          id={`tier1-form-${block.id}-${field.name}`}
                          type="file"
                          accept={field.accept}
                          disabled={Boolean(field.readOnly) || uploadingField === fieldKey}
                          onchange={(e) => {
                            const file = e.currentTarget.files?.[0];
                            void handleFileUpload(
                              field,
                              file,
                              (sha256) => {
                                singletonFormValues[block.id] = {
                                  ...values,
                                  [field.name]: sha256,
                                };
                              },
                              (msg) => {
                                singletonFormErrors[block.id] = msg;
                              },
                            );
                          }}
                        />
                        {#if currentSha}
                          <div class="flex items-center gap-2 text-xs text-muted-foreground">
                            <UploadIcon class="size-3.5" />
                            <span class="font-mono">{currentSha.slice(0, 12)}…</span>
                            {#if !field.readOnly}
                              <button
                                id={`tier1-form-${block.id}-${field.name}-clear`}
                                data-testid={`tier1-form-${block.id}-${field.name}-clear`}
                                type="button"
                                class="text-destructive underline"
                                onclick={() => {
                                  singletonFormValues[block.id] = {
                                    ...values,
                                    [field.name]: "",
                                  };
                                }}
                              >
                                {labelFor("Clear", "ล้าง")}
                              </button>
                            {/if}
                          </div>
                        {/if}
                      </div>
                    {:else}
                      <Input
                        id={`tier1-form-${block.id}-${field.name}`}
                        type={field.type === "date" ? "date" : field.type === "integer" ? "number" : "text"}
                        required={Boolean(field.required)}
                        disabled={Boolean(field.readOnly)}
                        placeholder={field.placeholder ?? ""}
                        value={String(values[field.name] ?? "")}
                        oninput={(e) => {
                          singletonFormValues[block.id] = {
                            ...values,
                            [field.name]: e.currentTarget.value,
                          };
                        }}
                      />
                    {/if}
                  </div>
                {/each}
              </div>

              {#if singletonFormErrors[block.id]}
                <p class="text-destructive text-sm">{singletonFormErrors[block.id]}</p>
              {/if}

              <div class="flex justify-end">
                <Button
                  id={`tier1-form-${block.id}-submit`}
                  data-testid={`tier1-form-${block.id}-submit`}
                  type="submit"
                  disabled={Boolean(singletonFormSaving[block.id])}
                >
                  {singletonFormSaving[block.id]
                    ? labelFor("Saving…", "กำลังบันทึก…")
                    : labelFor(block.submitLabelEn ?? "Save Changes", block.submitLabelLocal ?? "บันทึก")}
                </Button>
              </div>
            </form>
          {/if}
        </Card.Content>
      </Card.Root>
    {:else if block.type === "table"}
      {@const payload = (blockData[block.id] ?? {}) as { items?: Record<string, unknown>[] }}
      {@const rows = Array.isArray(payload.items) ? payload.items : []}
      {@const hasActions = Boolean(block.deleteAction || (block.rowActions && block.rowActions.length > 0))}
      <Card.Root>
        <Card.Header class="flex flex-row items-center justify-between gap-2">
          <Card.Title class="text-base">
            {labelFor(block.titleEn, block.titleLocal)}
          </Card.Title>
          {#if block.createForm}
            <Button
              id={`tier1-table-${block.id}-create-btn`}
              data-testid={`tier1-table-${block.id}-create-btn`}
              size="sm"
              onclick={() => openCreateDialog(block)}
            >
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
                    {#if hasActions}
                      <Table.Head class="text-right">{workspace.t.common.actions}</Table.Head>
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
                      {#if hasActions}
                        {@const rowIdStr = String(row[block.idKey ?? "id"] ?? "")}
                        {@const rowKey = `${block.id}:${rowIdStr}`}
                        <Table.Cell class="text-right">
                          <div class="flex items-center justify-end gap-1.5">
                            {#each block.rowActions ?? [] as action (action.id)}
                              {#if isRowActionVisible(action, row)}
                                {@const actionKey = `${block.id}:${action.id}:${rowIdStr}`}
                                <Button
                                  data-testid={`tier1-row-action-${block.id}-${action.id}`}
                                  data-row-id={rowIdStr}
                                  variant={action.variant ?? "outline"}
                                  size="sm"
                                  disabled={runningActionKey === actionKey}
                                  onclick={() => handleRowActionClick(block, action, row)}
                                >
                                  {labelFor(action.labelEn, action.labelLocal)}
                                </Button>
                              {/if}
                            {/each}
                            {#if block.deleteAction}
                              <Button
                                data-testid={`tier1-row-delete-${block.id}`}
                                data-row-id={rowIdStr}
                                variant="ghost"
                                size="icon"
                                disabled={deletingKey === rowKey}
                                onclick={() => handleDeleteRow(block, row)}
                                aria-label={workspace.t.common.archive}
                              >
                                <Trash2Icon class="size-4" />
                              </Button>
                            {/if}
                          </div>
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
                {#each optionsForField(field) as opt (opt.value)}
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
            {:else if field.type === "file_attachment"}
              {@const currentSha = String(formValues[field.name] ?? "")}
              {@const fieldKey = `${field.name}:${field.uploadPath ?? "/receipts"}`}
              <div class="space-y-2">
                <Input
                  id={`tier1-${field.name}`}
                  type="file"
                  accept={field.accept}
                  disabled={uploadingField === fieldKey}
                  onchange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    void handleFileUpload(
                      field,
                      file,
                      (sha256) => {
                        formValues[field.name] = sha256;
                      },
                      (msg) => {
                        formError = msg;
                      },
                    );
                  }}
                />
                {#if currentSha}
                  <div class="flex items-center gap-2 text-xs text-muted-foreground">
                    <UploadIcon class="size-3.5" />
                    <span class="font-mono">{currentSha.slice(0, 12)}…</span>
                    <button
                      id={`tier1-${field.name}-clear`}
                      data-testid={`tier1-${field.name}-clear`}
                      type="button"
                      class="text-destructive underline"
                      onclick={() => {
                        formValues[field.name] = "";
                      }}
                    >
                      {labelFor("Clear", "ล้าง")}
                    </button>
                  </div>
                {/if}
              </div>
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
          <Button
            id="tier1-create-cancel-btn"
            data-testid="tier1-create-cancel-btn"
            type="button"
            variant="outline"
            onclick={() => (activeCreateBlock = null)}
          >
            {workspace.t.common.cancel}
          </Button>
          <Button
            id="tier1-create-submit-btn"
            data-testid="tier1-create-submit-btn"
            type="submit"
            disabled={submitting || uploadingField !== null}
          >
            {submitting ? workspace.t.common.creating : workspace.t.common.create}
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root
  open={activePromptAction !== null}
  onOpenChange={(open) => {
    if (!open) activePromptAction = null;
  }}
>
  <Dialog.Content class="sm:max-w-md">
    {#if activePromptAction?.action.promptField}
      {@const promptField = activePromptAction.action.promptField}
      <Dialog.Header>
        <Dialog.Title>
          {labelFor(activePromptAction.action.labelEn, activePromptAction.action.labelLocal)}
        </Dialog.Title>
      </Dialog.Header>
      <form class="space-y-4" onsubmit={submitPromptAction}>
        <div class="space-y-1.5">
          <Label for="tier1-row-action-prompt">
            {labelFor(promptField.labelEn, promptField.labelLocal)}
            {#if promptField.required}
              <span class="text-destructive">*</span>
            {/if}
          </Label>
          <Textarea
            id="tier1-row-action-prompt"
            required={Boolean(promptField.required)}
            placeholder={promptField.placeholder ?? ""}
            value={promptValue}
            oninput={(e) => {
              promptValue = e.currentTarget.value;
            }}
          />
        </div>
        {#if promptError}
          <p class="text-destructive text-sm">{promptError}</p>
        {/if}
        <Dialog.Footer>
          <Button
            id="tier1-prompt-cancel-btn"
            data-testid="tier1-prompt-cancel-btn"
            type="button"
            variant="outline"
            onclick={() => (activePromptAction = null)}
          >
            {workspace.t.common.cancel}
          </Button>
          <Button
            id="tier1-prompt-submit-btn"
            data-testid="tier1-prompt-submit-btn"
            type="submit"
            variant={activePromptAction.action.variant ?? "default"}
            disabled={promptSubmitting}
          >
            {labelFor(activePromptAction.action.labelEn, activePromptAction.action.labelLocal)}
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
