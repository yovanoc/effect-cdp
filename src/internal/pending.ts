import { Deferred, Effect } from "effect";

import { CdpDisconnected, CdpProtocolError } from "../errors.js";
import { CdpRequestId, type SessionId } from "../types.js";

type PendingError = CdpDisconnected | CdpProtocolError;

interface PendingEntry {
  readonly deferred: Deferred.Deferred<unknown, PendingError>;
  readonly sessionId: SessionId | undefined;
  readonly method: string;
}

export const makePending = () => {
  const entries = new Map<CdpRequestId, PendingEntry>();
  let counter = 0;
  let closed: CdpDisconnected | undefined;

  const register = (method: string, sessionId: SessionId | undefined) =>
    Effect.suspend(() => {
      if (closed !== undefined) return Effect.fail(closed);
      const id = CdpRequestId.makeUnsafe(++counter);
      const deferred = Deferred.makeUnsafe<unknown, PendingError>();
      entries.set(id, { deferred, sessionId, method });
      return Effect.succeed({ id, deferred });
    });

  const cancel = (id: CdpRequestId) => Effect.sync(() => entries.delete(id));

  const drainSession = (sessionId: SessionId) => {
    const failure = Effect.fail(
      new CdpDisconnected({ reason: "TargetDetached" }),
    );
    for (const [id, entry] of entries) {
      if (entry.sessionId !== sessionId) continue;
      entries.delete(id);
      Deferred.doneUnsafe(entry.deferred, failure);
    }
  };

  const drainAll = (reason: CdpDisconnected["reason"]) =>
    Effect.sync(() => {
      if (closed !== undefined) return;
      closed = new CdpDisconnected({ reason });
      const failure = Effect.fail(closed);
      for (const { deferred } of entries.values()) {
        Deferred.doneUnsafe(deferred, failure);
      }
      entries.clear();
    });

  const respond = (
    id: CdpRequestId,
    response:
      | { readonly result: unknown }
      | { readonly error: { readonly code: number; readonly message: string } },
  ) => {
    const entry = entries.get(id);
    if (entry === undefined) return;
    if (
      "error" in response &&
      response.error.message === "No session with given id" &&
      entry.sessionId !== undefined
    ) {
      drainSession(entry.sessionId);
      return;
    }
    entries.delete(id);
    Deferred.doneUnsafe(
      entry.deferred,
      "error" in response
        ? Effect.fail(
            new CdpProtocolError({
              ...response.error,
              method: entry.method,
              sessionId: entry.sessionId,
            }),
          )
        : Effect.succeed(response.result),
    );
  };

  return { register, cancel, drainAll, drainSession, respond };
};

export type Pending = ReturnType<typeof makePending>;
