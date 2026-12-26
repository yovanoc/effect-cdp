import { Duration, Effect, Fiber, Schema, Stream } from "effect";

import type { CdpService } from "../Cdp.js";
import { CdpDisconnected, CdpTimeout, decodeError } from "../errors.js";
import * as Network from "../generated/Network.js";
import { CdpRequestId, type SessionId } from "../types.js";

export type NetworkResponse = typeof Network.Response.Type;

export interface WaitForResponseOptions {
  readonly timeout?: Duration.Duration;
}

const waitForEvent = Effect.fnUntraced(function* <
  A,
  NetResource extends { readonly url: string },
>(
  cdp: CdpService,
  sessionId: SessionId,
  event: {
    readonly method: string;
    readonly params: Schema.ConstraintDecoder<A>;
  },
  resourceOf: (params: A) => NetResource,
  urlPattern: string | RegExp,
  operation: string,
  opts?: WaitForResponseOptions,
) {
  const session = cdp.session(sessionId);
  const decode = Schema.decodeUnknownEffect(event.params);
  const wait = session.events.pipe(
    Stream.filter(({ method }) => method === event.method),
    Stream.mapEffect(({ params }) =>
      decode(params).pipe(Effect.mapError(decodeError(params))),
    ),
    Stream.map(resourceOf),
    Stream.filter(({ url }) =>
      typeof urlPattern === "string"
        ? url === urlPattern
        : url.search(urlPattern) !== -1,
    ),
    Stream.runHead,
    Effect.flatMap((result) =>
      result._tag === "Some"
        ? Effect.succeed(result.value)
        : Effect.fail(new CdpDisconnected({ reason: "SocketClosed" })),
    ),
  );

  // Traffic can arrive before Chromium acknowledges Network.enable.
  const listener = yield* Effect.forkScoped(wait, { startImmediately: true });
  yield* session.send(Network.enable, {});

  const timeout = opts?.timeout;
  const result = Fiber.join(listener);
  return yield* timeout === undefined
    ? result
    : result.pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new CdpTimeout({
                method: operation,
                requestId: CdpRequestId.makeUnsafe(0),
                durationMs: Duration.toMillis(timeout),
              }),
            ),
        }),
      );
}, Effect.scoped);

/**
 * Wait for the first `Network.responseReceived` event whose URL matches
 * `urlPattern`. Enables the Network domain and observes events passively.
 * Fails with `CdpTimeout` if `opts.timeout` elapses without a match.
 */
export const waitForResponse = (
  cdp: CdpService,
  sessionId: SessionId,
  urlPattern: string | RegExp,
  opts?: WaitForResponseOptions,
) =>
  waitForEvent(
    cdp,
    sessionId,
    Network.responseReceived,
    (params) => params.response,
    urlPattern,
    "Network.waitForResponse",
    opts,
  );

/**
 * Wait for the first `Network.requestWillBeSent` event whose URL matches
 * `urlPattern`. Enables the Network domain and observes events passively.
 * Fails with `CdpTimeout` if `opts.timeout` elapses without a match.
 */
export const waitForRequest = (
  cdp: CdpService,
  sessionId: SessionId,
  urlPattern: string | RegExp,
  opts?: WaitForResponseOptions,
) =>
  waitForEvent(
    cdp,
    sessionId,
    Network.requestWillBeSent,
    (params) => params.request,
    urlPattern,
    "Network.waitForRequest",
    opts,
  );
