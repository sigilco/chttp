// Transport seam for the ACP client.
//
// Declared as a base CLASS (not an interface): the client stores one as a
// field, and a function-bearing record can't live in a class field under the
// scriptc subset — a class member always can.

import type { JsonRpcRequest, JsonRpcResponse } from "./types.ts";

// Notification handler: receives parsed agent -> client notifications
// (session/update, session/request_permission as a notification shape, ...).
export type NotificationHandler = (n: JsonRpcRequest) => void;

// Reverse-request handler: receives parsed agent -> client REQUESTS (a method
// call with an id the client must answer).
export type ReverseRequestHandler = (req: JsonRpcRequest) => void;

export class Transport {
  _note: NotificationHandler | null = null;
  _reverse: ReverseRequestHandler | null = null;

  // Sends one request and resolves its matching response envelope.
  request(req: JsonRpcRequest, timeoutMs: number): Promise<JsonRpcResponse> {
    void req;
    void timeoutMs;
    return Promise.reject(new Error("Transport.request not implemented"));
  }

  // Writes a response envelope back to the peer (reverse-request answers).
  sendResponse(res: JsonRpcResponse): void {
    void res;
  }

  // Installed by AcpClient; every inbound notification lands here.
  setOnNotification(h: NotificationHandler): void {
    this._note = h;
  }

  // Installed by AcpClient; every inbound reverse-request lands here.
  setOnReverseRequest(h: ReverseRequestHandler): void {
    this._reverse = h;
  }

  // Delivers a notification to the installed handler (no-op before one
  // is set — the client wires it in its constructor).
  emitNote(n: JsonRpcRequest): void {
    if (this._note !== null) {
      this._note(n);
    }
  }

  // Delivers a reverse-request to the installed handler.
  emitReverse(req: JsonRpcRequest): void {
    if (this._reverse !== null) {
      this._reverse(req);
    }
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
