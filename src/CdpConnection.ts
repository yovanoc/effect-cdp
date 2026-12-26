import {
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Schedule,
  Scope,
} from "effect";
import { Socket } from "effect/socket";

import type { CdpConfig } from "./CdpConfig.js";
import { SessionRegistry } from "./SessionRegistry.js";
import { runDispatcher } from "./internal/dispatcher.js";
import { makeEventBus, type EventBus } from "./internal/eventBus.js";
import { makePending, type Pending } from "./internal/pending.js";

interface CdpConnectionShape {
  readonly socket: Socket.Socket;
  readonly writer: Socket.Writer;
  readonly defaultTimeout?: Duration.Duration | undefined;
  readonly eventBus: EventBus;
  readonly pending: Pending;
  readonly sessionRegistry: SessionRegistry["Service"];
}

const buildConnection = Effect.fnUntraced(function* (
  socket: Socket.Socket,
  config: typeof CdpConfig.Type,
) {
  const eventBus = yield* makeEventBus(config.eventBufferSize);
  const pending = makePending();
  const sessionRegistry = yield* SessionRegistry.make;
  const writer = yield* socket.writer;

  const run = Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const open = Scope.fork(scope).pipe(
      Effect.flatMap((attempt) =>
        socket.reader.pipe(
          Scope.provide(attempt),
          Effect.onExitIf(Exit.isFailure, (exit) => Scope.close(attempt, exit)),
        ),
      ),
    );
    const reader = yield* config.reconnect === undefined
      ? open
      : open.pipe(
          Effect.retry({
            schedule: Schedule.exponential(config.reconnect.baseDelay),
            times: config.reconnect.maxRetries,
          }),
        );
    yield* runDispatcher(reader, eventBus, pending);
  });

  yield* run.pipe(
    Effect.ignore,
    Effect.ensuring(
      pending.drainAll("SocketClosed").pipe(Effect.andThen(eventBus.end)),
    ),
    Effect.scoped,
    Effect.forkScoped,
  );
  // LIFO: notify callers before interrupting the reader and releasing the socket.
  yield* Effect.addFinalizer(() => pending.drainAll("ScopeFinalized"));

  return {
    socket,
    writer,
    defaultTimeout: config.defaultTimeout,
    eventBus,
    pending,
    sessionRegistry,
  };
});

export class CdpConnection extends Context.Service<
  CdpConnection,
  CdpConnectionShape
>()("CdpConnection", {
  make: Effect.fnUntraced(function* (config: typeof CdpConfig.Type) {
    const socket = yield* Socket.makeWebSocket(config.webSocketDebuggerUrl, {
      openTimeout: Duration.seconds(30),
    });
    return yield* buildConnection(socket, config);
  }),
}) {
  static readonly layerWithSocket = (
    config: typeof CdpConfig.Type,
    socketEffect: Effect.Effect<Socket.Socket, never, Scope.Scope>,
  ): Layer.Layer<CdpConnection> =>
    Layer.effect(
      CdpConnection,
      Effect.flatMap(socketEffect, (socket) => buildConnection(socket, config)),
    );

  static readonly layer = (
    config: typeof CdpConfig.Type,
    webSocketConstructor: Layer.Layer<Socket.WebSocketConstructor>,
  ): Layer.Layer<CdpConnection> =>
    Layer.effect(CdpConnection, CdpConnection.make(config)).pipe(
      Layer.provide(webSocketConstructor),
    );
}
