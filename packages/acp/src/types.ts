// ACP protocol types — Agent Client Protocol v1.

// ---------- JSON-RPC 2.0 envelopes ----------

export type RequestId = number | string;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: RequestId;
  method: string;
  params?: { [k: string]: unknown };
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: RequestId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

// ---------- ACP error codes ----------

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
export const AUTH_REQUIRED = -32000;
export const RESOURCE_NOT_FOUND = -32002;
export const REQUEST_CANCELLED = -32800;

// ---------- ACP initialization ----------

export interface ClientInfo {
  name: string;
  version: string;
  title?: string;
}

export interface AgentInfo {
  name: string;
  version: string;
  title?: string;
}

export interface FsCapabilities {
  readTextFile?: boolean;
  writeTextFile?: boolean;
}

export interface ElicitationCapabilities {
  form?: Record<string, never> | null;
  url?: Record<string, never> | null;
}

export interface SessionCapabilities {
  notices?: Record<string, never> | null;
  compaction?: Record<string, never> | null;
}

export interface ClientCapabilities {
  auth?: { terminal?: boolean };
  fs?: FsCapabilities;
  terminal?: boolean;
  elicitation?: ElicitationCapabilities | null;
  plan?: Record<string, never> | null;
  session?: SessionCapabilities | null;
  subagents?: Record<string, never> | null;
  [k: string]: unknown;
}

export interface PromptCapabilities {
  image?: boolean;
  audio?: boolean;
  embeddedContext?: boolean;
}

export interface McpCapabilities {
  http?: boolean;
  sse?: boolean;
}

export interface SessionCapabilitiesAgent {
  list?: Record<string, never> | null;
  delete?: Record<string, never> | null;
  title?: Record<string, never> | null;
  additionalDirectories?: Record<string, never> | null;
  systemPrompt?: { mode?: { override?: Record<string, never> | null } } | null;
  options?: Record<string, never> | null;
  resume?: Record<string, never> | null;
  close?: Record<string, never> | null;
}

export interface AgentAuthCapabilities {
  logout?: Record<string, never> | null;
  status?: Record<string, never> | null;
}

export interface AgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: PromptCapabilities;
  mcpCapabilities?: McpCapabilities;
  sessionCapabilities?: SessionCapabilitiesAgent;
  auth?: AgentAuthCapabilities;
  [k: string]: unknown;
}

export interface InitializeParams {
  protocolVersion: number;
  clientCapabilities: ClientCapabilities;
  clientInfo?: ClientInfo;
}

export interface InitializeResult {
  protocolVersion: number;
  agentCapabilities: AgentCapabilities;
  agentInfo?: AgentInfo;
  authMethods?: unknown[];
}

// ---------- ACP sessions ----------

export interface EnvVariable {
  name: string;
  value: string;
}

export interface McpServerStdio {
  name: string;
  command: string;
  args: string[];
  env: EnvVariable[];
}

export interface McpServerHttp {
  type: "http";
  name: string;
  url: string;
  headers: EnvVariable[];
}

export interface McpServerSse {
  type: "sse";
  name: string;
  url: string;
  headers: EnvVariable[];
}

export type McpServer = McpServerStdio | McpServerHttp | McpServerSse;

export interface ContentBlockText {
  type: "text";
  text: string;
}

export interface ContentBlockImage {
  type: "image";
  data: string;
  mimeType: string;
}

export interface ContentBlockAudio {
  type: "audio";
  data: string;
  mimeType: string;
}

export interface ContentBlockResourceLink {
  type: "resource_link";
  uri: string;
  name: string;
  mimeType?: string;
  description?: string;
}

export interface ContentBlockResource {
  type: "resource";
  resource: {
    uri: string;
    mimeType?: string;
    text?: string;
    blob?: string;
  };
}

export type ContentBlock =
  | ContentBlockText
  | ContentBlockImage
  | ContentBlockAudio
  | ContentBlockResourceLink
  | ContentBlockResource;

export interface SystemPrompt {
  mode: "append" | "override";
  content: ContentBlockText[];
}

export interface SessionNewParams {
  cwd: string;
  mcpServers: McpServer[];
  additionalDirectories?: string[];
  systemPrompt?: SystemPrompt;
  configOptions?: unknown[];
}

export interface SessionNewResult {
  sessionId: string;
  [k: string]: unknown;
}

export interface SessionLoadParams {
  sessionId: string;
  cwd: string;
  mcpServers: McpServer[];
  additionalDirectories?: string[];
  systemPrompt?: SystemPrompt;
  configOptions?: unknown[];
}

export interface SessionLoadResult {
  [k: string]: unknown;
}

export interface SessionResumeParams {
  sessionId: string;
  cwd: string;
  mcpServers: McpServer[];
  additionalDirectories?: string[];
  systemPrompt?: SystemPrompt;
  configOptions?: unknown[];
}

export interface SessionResumeResult {
  [k: string]: unknown;
}

export interface SessionCloseParams {
  sessionId: string;
}

export interface SessionCloseResult {
  [k: string]: unknown;
}

// ---------- ACP prompt turns ----------

export interface SessionPromptParams {
  sessionId: string;
  prompt: ContentBlock[];
}

export type StopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";

export interface SessionPromptResult {
  stopReason: StopReason;
}

export interface SessionCancelParams {
  sessionId: string;
}

// ---------- ACP session updates ----------

export interface SessionUpdateParams {
  sessionId: string;
  update: { [k: string]: unknown };
}

// ---------- ACP client reverse-requests ----------

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface ToolCallUpdate {
  toolCallId: string;
  title?: string;
  kind?: string;
  status?: string;
  [k: string]: unknown;
}

export interface SessionRequestPermissionParams {
  sessionId: string;
  toolCall: ToolCallUpdate;
  options: PermissionOption[];
}

export interface RequestPermissionOutcomeSelected {
  outcome: "selected";
  optionId: string;
}

export interface RequestPermissionOutcomeCancelled {
  outcome: "cancelled";
}

export type RequestPermissionOutcome =
  | RequestPermissionOutcomeSelected
  | RequestPermissionOutcomeCancelled;

export interface SessionRequestPermissionResult {
  outcome: RequestPermissionOutcome;
}

export interface FsReadTextFileParams {
  sessionId: string;
  path: string;
  line?: number;
  limit?: number;
}

export interface FsReadTextFileResult {
  content: string;
}

export interface FsWriteTextFileParams {
  sessionId: string;
  path: string;
  content: string;
}

export interface FsWriteTextFileResult {
  [k: string]: unknown;
}

export interface TerminalCreateParams {
  sessionId: string;
  command: string;
  args?: string[];
  env?: EnvVariable[];
  cwd?: string;
  outputByteLimit?: number;
}

export interface TerminalCreateResult {
  terminalId: string;
}

export interface TerminalOutputParams {
  sessionId: string;
  terminalId: string;
}

export interface TerminalOutputResult {
  output: string;
  truncated: boolean;
}

export interface TerminalWaitForExitParams {
  sessionId: string;
  terminalId: string;
}

export interface TerminalWaitForExitResult {
  exitCode: number | null;
  signal: string | null;
}

export interface TerminalKillParams {
  sessionId: string;
  terminalId: string;
}

export interface TerminalKillResult {
  [k: string]: unknown;
}

export interface TerminalReleaseParams {
  sessionId: string;
  terminalId: string;
}

export interface TerminalReleaseResult {
  [k: string]: unknown;
}

export interface ElicitationCreateParams {
  sessionId?: string;
  requestId?: string;
  toolCallId?: string;
  mode: "form" | "url";
  message: string;
  requestedSchema?: { [k: string]: unknown };
  url?: string;
  [k: string]: unknown;
}

export interface ElicitationCreateResult {
  action: string;
  content?: { [k: string]: unknown };
  [k: string]: unknown;
}

// ---------- ACP reverse-request handler types ----------

export type PermissionHandler = (
  params: SessionRequestPermissionParams,
) => SessionRequestPermissionResult | Promise<SessionRequestPermissionResult>;

export type FsReadHandler = (
  params: FsReadTextFileParams,
) => FsReadTextFileResult | Promise<FsReadTextFileResult>;

export type FsWriteHandler = (
  params: FsWriteTextFileParams,
) => FsWriteTextFileResult | Promise<FsWriteTextFileResult>;

export type TerminalCreateHandler = (
  params: TerminalCreateParams,
) => TerminalCreateResult | Promise<TerminalCreateResult>;

export type TerminalOutputHandler = (
  params: TerminalOutputParams,
) => TerminalOutputResult | Promise<TerminalOutputResult>;

export type TerminalWaitForExitHandler = (
  params: TerminalWaitForExitParams,
) => TerminalWaitForExitResult | Promise<TerminalWaitForExitResult>;

export type TerminalKillHandler = (
  params: TerminalKillParams,
) => TerminalKillResult | Promise<TerminalKillResult>;

export type TerminalReleaseHandler = (
  params: TerminalReleaseParams,
) => TerminalReleaseResult | Promise<TerminalReleaseResult>;

export type ElicitationHandler = (
  params: ElicitationCreateParams,
) => ElicitationCreateResult | Promise<ElicitationCreateResult>;
