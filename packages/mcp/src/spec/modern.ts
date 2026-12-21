// 2026-07-28: stateless requests. Every delta from the baseline is here:
//   - per-request version in params._meta (no initialize handshake)
//   - server/discover
//   - initialize, ping and logging/setLevel are removed
//   - results carry resultType and the serverInfo _meta; list/read results
//     carry CacheableResult hints (ttlMs, cacheScope)
// Not implemented: subscriptions/listen, MRTR (input_required), the tasks
// extension, Mcp-Method/Mcp-Name header validation.

import type { Server } from "../server.ts";
import { errorResponse, resultResponse } from "../jsonrpc.ts";
import type { JsonRpcRequest, JsonRpcResponse, RequestId } from "../types.ts";
import { SpecAdapter } from "./adapter.ts";

export const MODERN_VERSION = "2026-07-28";

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

function isRecord(v: unknown): boolean {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// The per-request protocol version tag, or null when the request carries none.
export function requestVersion(req: JsonRpcRequest): string | null {
  const params = req.params;
  if (params === undefined || params === null) {
    return null;
  }
  const meta = params["_meta"];
  if (!isRecord(meta)) {
    return null;
  }
  const v = (meta as { [k: string]: unknown })[META_VERSION];
  return typeof v === "string" ? v : null;
}

function isCacheableMethod(m: string): boolean {
  return (
    m === "tools/list" ||
    m === "prompts/list" ||
    m === "resources/list" ||
    m === "resources/read" ||
    m === "resources/templates/list"
  );
}

export class ModernSpec extends SpecAdapter {
  ttlMs: number;
  scope: string;

  constructor(ttlMs: number, scope: string) {
    super(MODERN_VERSION);
    this.ttlMs = ttlMs;
    this.scope = scope === "public" ? "public" : "private";
  }

  serverInfoMeta(server: Server): { [k: string]: unknown } {
    const meta: { [k: string]: unknown } = {};
    meta[META_SERVER_INFO] = { name: server._name, version: server._version };
    return meta;
  }

  intercept(server: Server, id: RequestId, method: string): JsonRpcResponse | null {
    if (method === "server/discover") {
      const r: { [k: string]: unknown } = {};
      r["supportedVersions"] = server._specs.versions();
      r["capabilities"] = server._capabilities();
      if (server._instructions !== null) {
        r["instructions"] = server._instructions;
      }
      r["resultType"] = "complete";
      r["ttlMs"] = this.ttlMs;
      r["cacheScope"] = this.scope;
      r["_meta"] = this.serverInfoMeta(server);
      return resultResponse(id, r);
    }
    if (method === "initialize" || method === "ping" || method === "logging/setLevel") {
      return errorResponse(id, -32601, "Method not found: " + method);
    }
    return null;
  }

  decorate(
    server: Server,
    id: RequestId,
    method: string,
    res: JsonRpcResponse | null,
  ): JsonRpcResponse | null {
    if (res === null || res.error !== undefined) {
      return res;
    }
    const src = res.result;
    if (!isRecord(src)) {
      return res;
    }
    const rec = src as { [k: string]: unknown };
    const out: { [k: string]: unknown } = {};
    const keys = Object.keys(rec);
    for (let i = 0; i < keys.length; i++) {
      out[keys[i]] = rec[keys[i]];
    }
    out["resultType"] = "complete";
    if (isCacheableMethod(method)) {
      out["ttlMs"] = this.ttlMs;
      out["cacheScope"] = this.scope;
    }
    const meta = this.serverInfoMeta(server);
    const prev = rec["_meta"];
    if (isRecord(prev)) {
      const pm = prev as { [k: string]: unknown };
      const pk = Object.keys(pm);
      for (let i = 0; i < pk.length; i++) {
        meta[pk[i]] = pm[pk[i]];
      }
    }
    out["_meta"] = meta;
    return resultResponse(id, out);
  }
}
