import { Deferred, Duration, Effect, Predicate, Schema } from "effect";
import type { Socket } from "effect/socket";

import { CdpDisconnected, CdpTimeout, decodeError } from "../errors.js";
import type { SessionId } from "../types.js";
import type { Pending } from "./pending.js";

const encodeFrame = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Json),
);

export const send = Effect.fnUntraced(function* (
  writer: Socket.Writer,
  pending: Pending,
  method: string,
  params: unknown,
  opts: {
    readonly sessionId: SessionId | undefined;
    readonly timeout: Duration.Duration | undefined;
  },
) {
  const hasParams =
    Predicate.isObject(params) && Object.keys(params).length > 0;
  const sessionId =
    method === "Target.detachFromTarget" &&
    hasParams &&
    typeof params["sessionId"] === "string"
      ? undefined
      : opts.sessionId;

  // Registration and cleanup bracket both the write and the reply wait.
  return yield* Effect.acquireUseRelease(
    pending.register(method, sessionId),
    Effect.fnUntraced(function* ({ id, deferred }) {
      const frame = {
        id,
        method,
        ...(hasParams ? { params } : {}),
        ...(sessionId === undefined ? {} : { sessionId }),
      };
      const raw = yield* encodeFrame(frame).pipe(
        Effect.mapError(decodeError(frame)),
      );
      const write = writer.write(raw).pipe(
        Effect.mapError(() => new CdpDisconnected({ reason: "SocketClosed" })),
        Effect.onError((cause) => Deferred.failCause(deferred, cause)),
      );
      // Shutdown and detach can settle the request even while the write is blocked.
      const request = Effect.forkScoped(write).pipe(
        Effect.andThen(Deferred.await(deferred)),
      );
      const timeout = opts.timeout;
      return yield* timeout === undefined
        ? request
        : request.pipe(
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.fail(
                  new CdpTimeout({
                    method,
                    requestId: id,
                    durationMs: Duration.toMillis(timeout),
                  }),
                ),
            }),
          );
    }),
    ({ id }) => pending.cancel(id),
  ).pipe(Effect.scoped);
});
