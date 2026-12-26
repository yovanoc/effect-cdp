import { Effect, Layer, Predicate, Schema } from "effect";
import { Socket } from "effect/socket";
import { Cdp } from "../Cdp.js";
import type { CdpConfig } from "../CdpConfig.js";

export class WebSocketDependencyMissing extends Schema.TaggedError<
  WebSocketDependencyMissing,
  { readonly brand: unique symbol }
>()("WebSocketDependencyMissing", { cause: Schema.Defect() }) {
  override readonly message =
    'Could not load "ws". Install it: bun add ws (or npm install ws).';
}

const openError = (cause: unknown, status?: number) =>
  new Socket.SocketOpenError({ kind: "Unknown", cause, status });

const closeWebSocket = (ws: Socket.WebSocketLike) =>
  Effect.try(() => ws.close(1000)).pipe(Effect.ignore);

/**
 * Creates a CDP layer that connects with custom WebSocket headers.
 *
 * This helper dynamically imports the `ws` library to create a WebSocket
 * with custom headers (e.g., `Authorization`). The `ws` package must be
 * installed separately:
 *
 * ```bash
 * bun add ws
 * # or
 * npm install ws
 * ```
 *
 * @since 1.0.0
 */
export const layerWithAuthHeaders = (
  config: typeof CdpConfig.Type,
  headers: Readonly<Record<string, string>>,
): Layer.Layer<Cdp, WebSocketDependencyMissing> =>
  Layer.unwrap(
    Effect.tryPromise({
      try: () => import("ws"),
      catch: (cause) => new WebSocketDependencyMissing({ cause }),
    }).pipe(
      Effect.map(({ default: WebSocket }) =>
        Cdp.layerWithSocket(
          config,
          Socket.fromWebSocket(
            Effect.acquireRelease(
              Effect.try({
                try: () =>
                  new WebSocket(config.webSocketDebuggerUrl, { headers }),
                catch: (cause) =>
                  new Socket.SocketError({ reason: openError(cause) }),
              }),
              closeWebSocket,
            ),
            { openTimeout: "30 seconds" },
          ),
        ),
      ),
    ),
  );

interface WorkersWebSocket extends Socket.WebSocketLike {
  accept(): void;
}

const WorkersWebSocket = Schema.declare<WorkersWebSocket>(
  (input): input is WorkersWebSocket =>
    Predicate.isObject(input) &&
    typeof input["readyState"] === "number" &&
    typeof input["accept"] === "function" &&
    typeof input["addEventListener"] === "function" &&
    typeof input["removeEventListener"] === "function" &&
    typeof input["send"] === "function" &&
    typeof input["close"] === "function",
).annotate({ identifier: "WorkersWebSocket" });

const fetchCloudflareWebSocket = Effect.fnUntraced(function* (
  url: string,
  headers: Readonly<Record<string, string>>,
) {
  const endpoint = URL.parse(url);
  if (
    endpoint === null ||
    !["ws:", "wss:", "http:", "https:"].includes(endpoint.protocol)
  ) {
    return yield* openError("Expected an absolute WebSocket or HTTP URL");
  }
  if (endpoint.protocol === "wss:") endpoint.protocol = "https:";
  if (endpoint.protocol === "ws:") endpoint.protocol = "http:";

  const response = yield* Effect.tryPromise({
    try: (signal) => {
      const requestHeaders = new Headers(headers);
      requestHeaders.set("Upgrade", "websocket");
      return fetch(endpoint, {
        headers: requestHeaders,
        redirect: "manual",
        signal,
      });
    },
    catch: openError,
  });

  if (response.status !== 101) {
    yield* Effect.tryPromise(
      () => response.body?.cancel() ?? Promise.resolve(),
    ).pipe(Effect.ignore);
    return yield* openError(
      "Workers WebSocket upgrade rejected",
      response.status,
    );
  }

  return yield* Schema.decodeUnknownEffect(WorkersWebSocket)(
    "webSocket" in response ? response.webSocket : undefined,
  ).pipe(
    Effect.mapError(() =>
      openError(
        "Workers upgrade response missing an accept-capable WebSocket",
        101,
      ),
    ),
  );
});

/**
 * Creates a CDP layer for Cloudflare Workers using the native
 * `fetch` WebSocket upgrade mechanism.
 *
 * Unlike {@link layerWithAuthHeaders}, this does not require the `ws` library.
 * It uses Cloudflare's non-standard `fetch` WebSocket response to obtain a
 * connected {@link WebSocket} directly.
 *
 * @example
 * ```ts
 * import { layerCloudflare } from "effect-cdp/layers/AuthWebSocket"
 *
 * const cdpLayer = layerCloudflare(config, { Authorization: "Bearer my-token" })
 * ```
 *
 * @since 1.0.0
 */
export const layerCloudflare = (
  config: typeof CdpConfig.Type,
  headers: Readonly<Record<string, string>>,
): Layer.Layer<Cdp, Socket.SocketOpenError> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const ws = yield* Effect.acquireRelease(
        fetchCloudflareWebSocket(config.webSocketDebuggerUrl, headers),
        closeWebSocket,
        { interruptible: true },
      );
      yield* Effect.try({ try: () => ws.accept(), catch: openError });
      return Cdp.layerWithSocket(
        config,
        Socket.fromWebSocket(Effect.succeed(ws), { disableReconnects: true }),
      );
    }),
  );
