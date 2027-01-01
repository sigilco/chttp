// Shared test helpers: an in-memory transport that records what the client
// sent and lets the test drive inbound frames (responses, notifications and
// reverse-requests) deterministically.

import { Transport } from "../dist/esm/index.js";

// A transport that never touches a child process. The test resolves pending
// requests explicitly with `respond(id, result)` and pushes frames back with
// `deliver(frame)`.
export class FakeTransport extends Transport {
  constructor() {
    super();
    this.sent = [];
    this.answered = [];
    this.closed = false;
    this.pending = new Map();
  }

  request(req, timeoutMs) {
    void timeoutMs;
    this.sent.push(req);
    if (req.id === undefined || req.id === null) {
      // A notification: nothing to answer.
      return Promise.resolve({ jsonrpc: "2.0", id: "", result: {} });
    }
    return new Promise((resolve, reject) => {
      this.pending.set(req.id, { resolve, reject });
    });
  }

  sendResponse(res) {
    this.answered.push(res);
  }

  // Delivers an inbound frame: a request (method + id) goes to the reverse
  // handler, anything else to the notification handler.
  deliver(frame) {
    if (frame.method !== undefined && frame.id !== undefined) {
      this.emitReverse(frame);
      return;
    }
    this.emitNote(frame);
  }

  // Resolves a pending request with a result envelope.
  respond(id, result) {
    const slot = this.pending.get(id);
    if (slot === undefined) {
      throw new Error(`no pending request for id ${id}`);
    }
    this.pending.delete(id);
    slot.resolve({ jsonrpc: "2.0", id, result });
  }

  // Resolves a pending request with an error envelope.
  respondError(id, code, message) {
    const slot = this.pending.get(id);
    if (slot === undefined) {
      throw new Error(`no pending request for id ${id}`);
    }
    this.pending.delete(id);
    slot.resolve({ jsonrpc: "2.0", id, error: { code, message } });
  }

  // Fails a pending request (transport-level failure).
  fail(id, err) {
    const slot = this.pending.get(id);
    if (slot === undefined) {
      throw new Error(`no pending request for id ${id}`);
    }
    this.pending.delete(id);
    slot.reject(err);
  }

  close() {
    this.closed = true;
    return Promise.resolve();
  }

  // The last request sent, for assertions.
  last() {
    return this.sent[this.sent.length - 1];
  }

  // All requests with the given method.
  withMethod(method) {
    return this.sent.filter((r) => r.method === method);
  }
}

// Lets the event loop turn so a promise chain can settle.
export function tick(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
