// ELF smoke entry for @chttp/mcp — built by `scriptc build` in
// test/elf.test.sh (not by tsc). Parses one JSON-RPC request from argv[2],
// dispatches it through Server.handleRequest, prints the response envelope,
// then prints an SSE progress frame — end-to-end proof that dispatch,
// validation, wrapping, and the SSE encoder all lower and run natively.

import {
  encodeSseEvent,
  errorFor,
  MemoryEventStore,
  parseBody,
  progressNotification,
  Server,
} from "../src/index.ts";
import type { StandardSchemaV1 } from "../src/index.ts";

function echoSchema(): StandardSchemaV1 {
  return {
    "~standard": {
      version: 1,
      vendor: "elf-smoke",
      validate: function (v: unknown): unknown {
        return { value: v };
      },
    },
  };
}

const server: Server = new Server({
  name: "elf-smoke",
  version: "0.1.0",
  emitJsonSchema: function (): { [k: string]: unknown } {
    return { type: "object" };
  },
});

server.tool(
  "echo",
  echoSchema(),
  async function (input: unknown): Promise<string> {
    return JSON.stringify(input);
  },
  { description: "echoes arguments" },
);

const raw: string = process.argv.length > 2 ? process.argv[2] : "";
if (process.argv.length > 3 && process.argv[3] === "reverse") {
  server.registerReverseChannel(async function (sessionId, reverseReq) {
    server._receiveReverseResponse(
      {
        jsonrpc: "2.0",
        id: reverseReq.id === undefined || reverseReq.id === null ? null : reverseReq.id,
        result: { ok: true },
      },
      sessionId,
    );
    return true;
  });
  const reverseOut = await server.request("sess", "ping", {}, { timeoutMs: 1000 });
  const store = new MemoryEventStore(4);
  const firstId = await store.storeEvent("sess", "{}");
  await store.storeEvent("sess", "{}");
  let replayed = 0;
  const replayStream = await store.replayEventsAfter(firstId, async function () {
    replayed += 1;
  });
  console.log(
    "reverse-smoke: " +
      JSON.stringify(reverseOut) +
      " replay:" +
      String(replayed) +
      " stream:" +
      String(replayStream),
  );
  process.exit(0);
}
// "envelope" mode answers a parse failure on id null instead of throwing
// (the shape every transport sends); it aborted before JsonRpcResponse.id
// admitted null.
if (process.argv.length > 3 && process.argv[3] === "envelope") {
  try {
    parseBody(raw);
  } catch (e) {
    console.log(JSON.stringify(errorFor(null, e)));
    process.exit(0);
  }
}
const req = parseBody(raw);
const res = await server.handleRequest(req);
if (res === null) {
  console.log("NOTIFY");
} else {
  console.log(JSON.stringify(res));
}
console.log(encodeSseEvent(JSON.stringify(progressNotification("t", 1, 2, null)), null, null));
