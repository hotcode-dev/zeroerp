<script lang="ts">
  import { errMessage } from "#lib/utils.js";
  import { apiFetch } from "#lib/api/client.ts";
  import * as Alert from "#lib/components/ui/alert";
  import { Button } from "#lib/components/ui/button";
  import { Input } from "#lib/components/ui/input";
  import { Spinner } from "#lib/components/ui/spinner";
  import { workspace } from "#lib/state/workspace.svelte.ts";
  import BotIcon from "@lucide/svelte/icons/bot";
  import SendIcon from "@lucide/svelte/icons/send";

  interface ChatTurn {
    role: "user" | "assistant";
    content: string;
  }

  // M3: the API request schema caps history at 20 messages; send at most the 20
  // most recent prior turns so a long conversation can never 400 mid-chat.
  const HISTORY_CAP = 20;

  let turns = $state<ChatTurn[]>([]);
  let draft = $state("");
  let sending = $state(false);
  let error = $state<string | null>(null);

  async function send() {
    const message = draft.trim();
    if (!message || sending) return;
    sending = true;
    error = null;
    turns = [...turns, { role: "user", content: message }];
    draft = "";
    try {
      const history = turns.slice(0, -1).slice(-HISTORY_CAP);
      const res = await apiFetch<{ answer: string; toolCalls: string[]; remaining: number }>(
        "/api/v1/assistant/chat",
        {
          method: "POST",
          body: JSON.stringify({ message, ...(history.length > 0 ? { history } : {}) }),
        },
      );
      turns = [...turns, { role: "assistant", content: res.answer }];
    } catch (err) {
      // ApiClientError carries the API's wire message (e.g. QUOTA_EXCEEDED 429),
      // so a quota hit renders the server's clear explanation, not a generic failure.
      error = errMessage(err, workspace.t.assistant.failed);
    } finally {
      sending = false;
    }
  }
</script>

<div class="flex flex-1 flex-col gap-4" data-testid="assistant-page">
  <header>
    <h1 class="flex items-center gap-2 text-lg font-semibold tracking-tight">
      <BotIcon class="text-primary size-5 shrink-0" />
      {workspace.t.assistant.title}
    </h1>
    <p class="text-muted-foreground mt-1 text-sm">{workspace.t.assistant.subtitle}</p>
  </header>

  <div
    id="assistant-messages"
    data-testid="assistant-messages"
    class="bg-card flex h-[55vh] min-h-64 flex-col gap-3 overflow-y-auto rounded-lg border p-4"
  >
    {#if turns.length === 0 && !sending}
      <p class="text-muted-foreground m-auto max-w-md text-center text-sm">
        {workspace.t.assistant.emptyHint}
      </p>
    {/if}
    {#each turns as turn, idx (idx)}
      <div
        class={turn.role === "user"
          ? "bg-primary text-primary-foreground ml-auto max-w-[85%] rounded-lg px-3 py-2 text-sm sm:max-w-[70%]"
          : "bg-muted max-w-[85%] rounded-lg px-3 py-2 text-sm sm:max-w-[70%]"}
      >
        <p class="whitespace-pre-wrap break-words">{turn.content}</p>
      </div>
    {/each}
    {#if sending}
      <div
        class="bg-muted text-muted-foreground flex max-w-[85%] items-center gap-2 rounded-lg px-3 py-2 text-sm"
        data-testid="assistant-thinking"
      >
        <Spinner class="size-3.5 shrink-0" /> {workspace.t.assistant.thinking}
      </div>
    {/if}
    {#if error}
      <Alert.Root variant="destructive" data-testid="assistant-error">
        <Alert.Title>Error</Alert.Title>
        <Alert.Description>{error}</Alert.Description>
      </Alert.Root>
    {/if}
  </div>

  <form
    class="flex gap-2"
    data-testid="assistant-composer"
    onsubmit={(e) => {
      e.preventDefault();
      void send();
    }}
  >
    <Input
      id="assistant-input"
      data-testid="assistant-input"
      bind:value={draft}
      placeholder={workspace.t.assistant.placeholder}
      aria-label={workspace.t.assistant.title}
      disabled={sending}
    />
    <Button
      id="assistant-send"
      data-testid="assistant-send"
      type="submit"
      disabled={sending || draft.trim().length === 0}
    >
      <SendIcon /> {workspace.t.assistant.send}
    </Button>
  </form>
</div>