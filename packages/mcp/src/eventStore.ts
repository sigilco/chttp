// In-memory EventStore implementation for Streamable HTTP resumability.
//
// The store is deliberately small and dependency-free. It is useful for a
// single-process server and as the reference implementation for replicated
// stores: event ids are opaque, messages are retained as canonical JSON text,
// and replay returns the stream id so the transport can reject cross-session
// resume attempts.

import { randomUUID } from "node:crypto";
import type { EventReplaySend, EventStore } from "./types.ts";

export class MemoryEventStore implements EventStore {
  _ids: string[];
  _streams: string[];
  _messages: string[];
  _limit: number;

  // limit is the maximum retained event count across all streams. Once full,
  // the oldest events are evicted; clients resuming from an evicted id receive
  // the standard unknown-event failure instead of a silently truncated tail.
  constructor(limit?: number) {
    this._ids = [];
    this._streams = [];
    this._messages = [];
    this._limit = limit === undefined ? 1024 : Math.max(1, Math.floor(limit));
  }

  async storeEvent(streamId: string, messageJson: string): Promise<string> {
    const id = randomUUID();
    this._ids.push(id);
    this._streams.push(streamId);
    this._messages.push(messageJson);
    while (this._ids.length > this._limit) {
      this._ids.splice(0, 1);
      this._streams.splice(0, 1);
      this._messages.splice(0, 1);
    }
    return id;
  }

  async replayEventsAfter(lastEventId: string, send: EventReplaySend): Promise<string | null> {
    let at = -1;
    for (let i = 0; i < this._ids.length; i++) {
      if (this._ids[i] === lastEventId) {
        at = i;
      }
    }
    if (at < 0) {
      return null;
    }
    const streamId = this._streams[at];
    const ids: string[] = [];
    const messages: string[] = [];
    for (let i = at + 1; i < this._ids.length; i++) {
      if (this._streams[i] === streamId) {
        ids.push(this._ids[i]);
        messages.push(this._messages[i]);
      }
    }
    for (let i = 0; i < ids.length; i++) {
      await send(ids[i], messages[i]);
    }
    return streamId;
  }
}
