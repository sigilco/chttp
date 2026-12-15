// Shared emitted helpers for the Node and fetch dispatch generators.

// Static route segments are stored in canonical percent-encoded wire form.
// Incoming path segments may carry lowercase hex, and percent-encoded octets
// are case-insensitive, so generated matchers compare triplets by value.
// Kept as emitted source instead of a router contract member: the generated
// module remains self-contained apart from the frozen contract surface.
export function staticSegmentMatcherSource(): string {
  return [
    "function __chttpHexValue(code: number): number {",
    "  if (code >= 48 && code <= 57) {",
    "    return code - 48",
    "  }",
    "  if (code >= 65 && code <= 70) {",
    "    return code - 55",
    "  }",
    "  if (code >= 97 && code <= 102) {",
    "    return code - 87",
    "  }",
    "  return -1",
    "}",
    "",
    "function __chttpStaticSegEq(value: string, seg: string): boolean {",
    "  if (value.length !== seg.length) {",
    "    return false",
    "  }",
    "  for (let i = 0; i < seg.length; i++) {",
    "    const a = value.charCodeAt(i)",
    "    const b = seg.charCodeAt(i)",
    "    if (",
    "      a === 37 &&",
    "      b === 37 &&",
    "      i + 2 < seg.length &&",
    "      __chttpHexValue(value.charCodeAt(i + 1)) >= 0 &&",
    "      __chttpHexValue(value.charCodeAt(i + 2)) >= 0 &&",
    "      __chttpHexValue(seg.charCodeAt(i + 1)) >= 0 &&",
    "      __chttpHexValue(seg.charCodeAt(i + 2)) >= 0",
    "    ) {",
    "      if (",
    "        __chttpHexValue(value.charCodeAt(i + 1)) !== __chttpHexValue(seg.charCodeAt(i + 1)) ||",
    "        __chttpHexValue(value.charCodeAt(i + 2)) !== __chttpHexValue(seg.charCodeAt(i + 2))",
    "      ) {",
    "        return false",
    "      }",
    "      i = i + 2",
    "      continue",
    "    }",
    "    if (a !== b) {",
    "      return false",
    "    }",
    "  }",
    "  return true",
    "}",
    "",
  ].join("\n");
}
