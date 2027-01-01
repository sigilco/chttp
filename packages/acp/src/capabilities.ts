// Capability helpers for the ACP client.
//
// ACP capabilities are capability objects, not booleans: an omitted or null
// field means "unsupported", and `{}` means "supported with no sub-options".
// The helpers here build the client-side capability record and read the
// agent-side one without pulling the whole protocol surface into the caller.

import type { AgentCapabilities, ClientCapabilities } from "./types.ts";

function isRecord(v: unknown): boolean {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// A capability object that is present and non-null. `{}` counts as present.
function has(obj: unknown): boolean {
  return isRecord(obj);
}

export interface FsCapabilityOptions {
  readTextFile?: boolean;
  writeTextFile?: boolean;
}

export interface ClientCapabilityOptions {
  // `fs.readTextFile` / `fs.writeTextFile` — the agent may call the client.
  fs?: FsCapabilityOptions;
  // `terminal` — the agent may call terminal/* methods.
  terminal?: boolean;
  // `auth.terminal` — the client can reproduce the agent invocation in a
  // terminal, so the agent may advertise terminal auth methods.
  authTerminal?: boolean;
  // `elicitation` — the client can answer elicitation/create. Omitted means
  // unsupported.
  elicitation?: { form?: boolean; url?: boolean };
  // `plan` — the client handles plan_update / plan_removed updates.
  plan?: boolean;
  // `session.notices` — the client presents live notice updates.
  notices?: boolean;
  // `session.compaction` — the client handles compaction_update /
  // compaction_summary_chunk updates.
  compaction?: boolean;
  // `subagents` — the client handles subagent_update, session_message and
  // session_message_chunk updates.
  subagents?: boolean;
}

// Builds the `clientCapabilities` record for initialize.params.
// Every capability is OPTIONAL; only the ones the caller opts into are sent.
export function buildClientCapabilities(opts: ClientCapabilityOptions): ClientCapabilities {
  const out: ClientCapabilities = {};
  if (opts.fs !== undefined) {
    const fs: { readTextFile?: boolean; writeTextFile?: boolean } = {};
    if (opts.fs.readTextFile === true) {
      fs.readTextFile = true;
    }
    if (opts.fs.writeTextFile === true) {
      fs.writeTextFile = true;
    }
    out.fs = fs;
  }
  if (opts.terminal === true) {
    out.terminal = true;
  }
  if (opts.authTerminal === true) {
    out.auth = { terminal: true };
  }
  if (opts.elicitation !== undefined) {
    const modes: { form?: Record<string, never>; url?: Record<string, never> } = {};
    if (opts.elicitation.form === true) {
      modes.form = {};
    }
    if (opts.elicitation.url === true) {
      modes.url = {};
    }
    out.elicitation = modes;
  }
  if (opts.plan === true) {
    out.plan = {};
  }
  if (opts.notices === true || opts.compaction === true) {
    const session: { notices?: Record<string, never>; compaction?: Record<string, never> } = {};
    if (opts.notices === true) {
      session.notices = {};
    }
    if (opts.compaction === true) {
      session.compaction = {};
    }
    out.session = session;
  }
  if (opts.subagents === true) {
    out.subagents = {};
  }
  return out;
}

// Whether the agent advertised `session/load`.
export function agentSupportsLoadSession(caps: AgentCapabilities): boolean {
  return caps.loadSession === true;
}

function sessionCap(caps: AgentCapabilities, key: string): boolean {
  const sc = caps.sessionCapabilities;
  if (!isRecord(sc)) {
    return false;
  }
  const rec = sc as { [k: string]: unknown };
  return has(rec[key]);
}

// Whether the agent advertised `session/resume`.
export function agentSupportsResume(caps: AgentCapabilities): boolean {
  return sessionCap(caps, "resume");
}

// Whether the agent advertised `session/close`.
export function agentSupportsClose(caps: AgentCapabilities): boolean {
  return sessionCap(caps, "close");
}

// Whether the agent advertised `session/list`.
export function agentSupportsList(caps: AgentCapabilities): boolean {
  return sessionCap(caps, "list");
}

// Whether the agent advertised `session/delete`.
export function agentSupportsDelete(caps: AgentCapabilities): boolean {
  return sessionCap(caps, "delete");
}

// Whether the agent advertised `session/set_title`.
export function agentSupportsTitle(caps: AgentCapabilities): boolean {
  return sessionCap(caps, "title");
}

// Whether the agent advertised `additionalDirectories` on session lifecycle
// requests.
export function agentSupportsAdditionalDirectories(caps: AgentCapabilities): boolean {
  return sessionCap(caps, "additionalDirectories");
}

// Whether the agent advertised `systemPrompt` on session lifecycle requests.
export function agentSupportsSystemPrompt(caps: AgentCapabilities): boolean {
  return sessionCap(caps, "systemPrompt");
}

// Whether the agent supports the `override` systemPrompt mode (it must also
// advertise `systemPrompt` for the override mode to be usable).
export function agentSupportsSystemPromptOverride(caps: AgentCapabilities): boolean {
  if (!agentSupportsSystemPrompt(caps)) {
    return false;
  }
  const sc = caps.sessionCapabilities;
  if (!isRecord(sc)) {
    return false;
  }
  const sp = (sc as { systemPrompt?: unknown }).systemPrompt;
  if (!isRecord(sp)) {
    return false;
  }
  const mode = (sp as { mode?: unknown }).mode;
  if (!isRecord(mode)) {
    return false;
  }
  return has((mode as { override?: unknown }).override);
}

// Whether the agent advertised the `session/options` method.
export function agentSupportsOptions(caps: AgentCapabilities): boolean {
  return sessionCap(caps, "options");
}

// Whether the agent advertised `mcpCapabilities.http`.
export function agentSupportsMcpHttp(caps: AgentCapabilities): boolean {
  const m = caps.mcpCapabilities;
  if (!isRecord(m)) {
    return false;
  }
  return (m as { http?: boolean }).http === true;
}

// Whether the agent advertised `mcpCapabilities.sse`.
export function agentSupportsMcpSse(caps: AgentCapabilities): boolean {
  const m = caps.mcpCapabilities;
  if (!isRecord(m)) {
    return false;
  }
  return (m as { sse?: boolean }).sse === true;
}

// Whether the agent's prompt capabilities accept image blocks.
export function agentSupportsImage(caps: AgentCapabilities): boolean {
  const p = caps.promptCapabilities;
  if (!isRecord(p)) {
    return false;
  }
  return (p as { image?: boolean }).image === true;
}

// Whether the agent's prompt capabilities accept audio blocks.
export function agentSupportsAudio(caps: AgentCapabilities): boolean {
  const p = caps.promptCapabilities;
  if (!isRecord(p)) {
    return false;
  }
  return (p as { audio?: boolean }).audio === true;
}

// Whether the agent's prompt capabilities accept `resource` blocks.
export function agentSupportsEmbeddedContext(caps: AgentCapabilities): boolean {
  const p = caps.promptCapabilities;
  if (!isRecord(p)) {
    return false;
  }
  return (p as { embeddedContext?: boolean }).embeddedContext === true;
}
