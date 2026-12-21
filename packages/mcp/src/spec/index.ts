// SpecSet: the revisions one Server speaks, and request -> adapter selection.

import type { JsonRpcRequest } from "../types.ts";
import { SpecAdapter, type SpecOption } from "./adapter.ts";
import { LEGACY_VERSION, LegacySpec } from "./legacy.ts";
import { MODERN_VERSION, ModernSpec, requestVersion } from "./modern.ts";

export type { SpecAdapter, SpecOption, SpecTag } from "./adapter.ts";
export { LEGACY_VERSION } from "./legacy.ts";
export { MODERN_VERSION, requestVersion } from "./modern.ts";

function wants(opt: SpecOption, tag: string): boolean {
  if (opt === "auto") {
    return true;
  }
  if (typeof opt === "string") {
    return opt === tag;
  }
  for (let i = 0; i < opt.length; i++) {
    if (opt[i] === tag) {
      return true;
    }
  }
  return false;
}

export class SpecSet {
  // Newest first.
  adapters: SpecAdapter[];

  constructor(opt: SpecOption, ttlMs: number, scope: string) {
    this.adapters = [];
    if (wants(opt, MODERN_VERSION)) {
      this.adapters.push(new ModernSpec(ttlMs, scope));
    }
    if (wants(opt, LEGACY_VERSION)) {
      this.adapters.push(new LegacySpec());
    }
    if (this.adapters.length === 0) {
      throw new Error("spec: no supported revision selected");
    }
  }

  versions(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.adapters.length; i++) {
      out.push(this.adapters[i].version);
    }
    return out;
  }

  has(version: string): boolean {
    return this.byVersion(version) !== null;
  }

  byVersion(version: string): SpecAdapter | null {
    for (let i = 0; i < this.adapters.length; i++) {
      if (this.adapters[i].version === version) {
        return this.adapters[i];
      }
    }
    return null;
  }

  // A tagged request goes to its revision (null = unsupported). An untagged one
  // is a legacy request, except server/discover, which any era may probe with.
  pick(req: JsonRpcRequest, method: string): SpecAdapter | null {
    const tag = requestVersion(req);
    if (tag !== null) {
      return this.byVersion(tag);
    }
    if (method === "server/discover") {
      const modern = this.byVersion(MODERN_VERSION);
      if (modern !== null) {
        return modern;
      }
    }
    return this.byVersion(LEGACY_VERSION);
  }
}
