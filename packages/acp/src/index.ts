// @chttp/acp — Agent Client Protocol client (JSON-RPC 2.0 over stdio) for
// chttp apps, authored inside the scriptc compilable subset.
//
//   import { AcpClient, StdioTransport, buildClientCapabilities } from "@chttp/acp";
//   const client = new AcpClient({
//     name: "my-client", version: "0.1.0",
//     transport: new StdioTransport({ command: "my-agent" }),
//   });
//   await client.initialize();
//   const sid = await client.newSession({ cwd: "/repo", mcpServers: [] });
//   const turn = await client.prompt(sid, [{ type: "text", text: "hi" }]);

export { PROTOCOL_VERSION, AcpClient } from "./client.ts";
export type { AcpClientOpts, UpdateHandler } from "./client.ts";

export { StdioTransport } from "./stdio.ts";
export type { StdioTransportOpts } from "./stdio.ts";
export { Transport } from "./transport.ts";
export type { NotificationHandler, ReverseRequestHandler } from "./transport.ts";

export { buildClientCapabilities } from "./capabilities.ts";
export type { ClientCapabilityOptions } from "./capabilities.ts";
export {
  agentSupportsLoadSession,
  agentSupportsResume,
  agentSupportsClose,
  agentSupportsList,
  agentSupportsDelete,
  agentSupportsTitle,
  agentSupportsAdditionalDirectories,
  agentSupportsSystemPrompt,
  agentSupportsSystemPromptOverride,
  agentSupportsOptions,
  agentSupportsMcpHttp,
  agentSupportsMcpSse,
  agentSupportsImage,
  agentSupportsAudio,
  agentSupportsEmbeddedContext,
} from "./capabilities.ts";

// JSON-RPC building blocks.
export {
  errorFor,
  errorResponse,
  isNotification,
  notification,
  parseBody,
  parseRequest,
  requestId,
  resultResponse,
} from "./jsonrpc.ts";

export { JsonRpcError, AcpError } from "./errors.ts";
export {
  PARSE_ERROR,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  INVALID_PARAMS,
  INTERNAL_ERROR,
  AUTH_REQUIRED,
  RESOURCE_NOT_FOUND,
  REQUEST_CANCELLED,
} from "./types.ts";

// Types.
export type {
  AgentCapabilities,
  AgentInfo,
  ClientCapabilities,
  ClientInfo,
  ContentBlock,
  ContentBlockText,
  ContentBlockImage,
  ContentBlockAudio,
  ContentBlockResourceLink,
  ContentBlockResource,
  EnvVariable,
  ElicitationCapabilities,
  ElicitationCreateParams,
  ElicitationCreateResult,
  ElicitationHandler,
  FsCapabilities,
  FsReadHandler,
  FsReadTextFileParams,
  FsReadTextFileResult,
  FsWriteHandler,
  FsWriteTextFileParams,
  FsWriteTextFileResult,
  InitializeParams,
  InitializeResult,
  JsonRpcErrorObject,
  JsonRpcRequest,
  JsonRpcResponse,
  McpCapabilities,
  McpServer,
  McpServerStdio,
  McpServerHttp,
  McpServerSse,
  PermissionHandler,
  PermissionOption,
  PromptCapabilities,
  RequestId,
  RequestPermissionOutcome,
  RequestPermissionOutcomeSelected,
  RequestPermissionOutcomeCancelled,
  SessionCancelParams,
  SessionCloseParams,
  SessionLoadParams,
  SessionNewParams,
  SessionNewResult,
  SessionPromptParams,
  SessionPromptResult,
  SessionRequestPermissionParams,
  SessionRequestPermissionResult,
  SessionUpdateParams,
  StopReason,
  SystemPrompt,
  TerminalCreateHandler,
  TerminalCreateParams,
  TerminalCreateResult,
  TerminalKillHandler,
  TerminalKillParams,
  TerminalKillResult,
  TerminalOutputHandler,
  TerminalOutputParams,
  TerminalOutputResult,
  TerminalReleaseHandler,
  TerminalReleaseParams,
  TerminalReleaseResult,
  TerminalWaitForExitHandler,
  TerminalWaitForExitParams,
  TerminalWaitForExitResult,
  ToolCallUpdate,
} from "./types.ts";
