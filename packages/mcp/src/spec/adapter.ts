// Spec adapters: everything that differs between MCP protocol revisions lives
// behind this seam, one file per revision. The Server core is revision-neutral
// (JSON-RPC routing, tools, resources, prompts); an adapter only answers
// revision-owned methods before routing and reshapes results after it.
//
// The base class is the 2025-06-18 behaviour: no hooks, results untouched.

import type { Server } from "../server.ts";
import type { JsonRpcResponse, RequestId } from "../types.ts";

// Closed set of revisions this package can speak. Adding a revision means one
// new adapter file and one entry here; nothing else in the core changes.
export type SpecTag = "2025-06-18" | "2026-07-28";

// "auto" serves every revision (newest first); a tag or list pins the set.
export type SpecOption = "auto" | SpecTag | SpecTag[];

export class SpecAdapter {
  version: string;

  constructor(version: string) {
    this.version = version;
  }

  // Revision-owned methods (e.g. server/discover) and removed ones, answered
  // before routing. null means "not mine, route normally".
  intercept(_server: Server, _id: RequestId, _method: string): JsonRpcResponse | null {
    return null;
  }

  // Reshape a routed result (envelope fields, cache hints). null passes through.
  decorate(
    _server: Server,
    _id: RequestId,
    _method: string,
    res: JsonRpcResponse | null,
  ): JsonRpcResponse | null {
    return res;
  }
}
