// 2025-06-18: the baseline the Server core implements (initialize handshake,
// ping, logging/setLevel, Mcp-Session-Id). No deltas, so no overrides.

import { SpecAdapter } from "./adapter.ts";

export const LEGACY_VERSION = "2025-06-18";

export class LegacySpec extends SpecAdapter {
  constructor() {
    super(LEGACY_VERSION);
  }
}
