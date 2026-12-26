import { Context, Effect, Layer, Schema, Stream } from "effect";
import type { Duration, Scope } from "effect";
import type { Socket } from "effect/socket";

import type { CdpConfig } from "./CdpConfig.js";
import { CdpConnection } from "./CdpConnection.js";
import type { SessionRegistry } from "./SessionRegistry.js";
import {
  type CdpDecodeError,
  type CdpDisconnected,
  type CdpProtocolError,
  type CdpTimeout,
  decodeError,
} from "./errors.js";
import type { RawCdpEvent } from "./internal/eventBus.js";
import { send as sendInternal } from "./internal/send.js";
import type { SessionId } from "./types.js";

export type CdpError =
  | CdpDecodeError
  | CdpDisconnected
  | CdpProtocolError
  | CdpTimeout;

export interface CdpCommand<Params = unknown, Result = unknown> {
  readonly method: string;
  readonly params: Schema.Schema<Params>;
  readonly result: Schema.Schema<Result>;
}

export interface CdpSendOptions {
  readonly sessionId?: SessionId;
  readonly timeout?: Duration.Duration;
}

export interface CdpSession {
  readonly send: <Params, Result>(
    cmd: CdpCommand<Params, Result>,
    params: Params,
    opts?: Omit<CdpSendOptions, "sessionId">,
  ) => Effect.Effect<Result, CdpError>;
  readonly events: Stream.Stream<RawCdpEvent>;
}

export interface CdpService {
  readonly send: <Params, Result>(
    cmd: CdpCommand<Params, Result>,
    params: Params,
    opts?: CdpSendOptions,
  ) => Effect.Effect<Result, CdpError>;
  readonly session: (sessionId: SessionId) => CdpSession;
  readonly root: CdpSession;
  readonly events: Stream.Stream<RawCdpEvent>;
  readonly registry: SessionRegistry["Service"];
}

const _modNode = "@effect/platform-node";
const _modBun = "@effect/platform-bun";

type _NodePlatform = typeof import("@effect/platform-node");
type _BunPlatform = typeof import("@effect/platform-bun");

export class Cdp extends Context.Service<Cdp, CdpService>()("Cdp", {
  make: Effect.fnUntraced(function* () {
    const connection = yield* CdpConnection;

    const sendCommand = Effect.fnUntraced(function* <Params, Result>(
      cmd: CdpCommand<Params, Result>,
      params: Params,
      opts: CdpSendOptions = {},
    ): Effect.fn.Return<Result, CdpError> {
      const encodedParams = yield* Schema.encodeEffect(
        cmd.params as Schema.Codec<Params, unknown>,
      )(params).pipe(Effect.mapError(decodeError(params)));
      const rawResult = yield* sendInternal(
        connection.writer,
        connection.pending,
        cmd.method,
        encodedParams,
        {
          sessionId: opts.sessionId,
          timeout: opts.timeout ?? connection.defaultTimeout,
        },
      );
      return yield* Schema.decodeUnknownEffect(
        cmd.result as Schema.Codec<Result, unknown>,
      )(rawResult).pipe(Effect.mapError(decodeError(rawResult)));
    });

    const allEvents = connection.eventBus.subscribe;

    const root: CdpSession = {
      send: sendCommand,
      events: allEvents.pipe(
        Stream.filter((event) => event.sessionId === undefined),
      ),
    };

    const session = (sessionId: SessionId): CdpSession => ({
      send: (cmd, params, opts) =>
        sendCommand(cmd, params, { ...opts, sessionId }),
      events: allEvents.pipe(
        Stream.filter((event) => event.sessionId === sessionId),
      ),
    });

    return {
      send: sendCommand,
      session,
      root,
      events: allEvents,
      registry: connection.sessionRegistry,
    };
  }),
}) {
  static readonly layerWithSocket = (
    config: typeof CdpConfig.Type,
    socketEffect: Effect.Effect<Socket.Socket, never, Scope.Scope>,
  ): Layer.Layer<Cdp> =>
    Layer.effect(Cdp, Cdp.make()).pipe(
      Layer.provide(CdpConnection.layerWithSocket(config, socketEffect)),
    );

  static readonly layerNode = (
    config: typeof CdpConfig.Type,
  ): Layer.Layer<Cdp, never, never> =>
    Layer.unwrap(
      Effect.promise<_NodePlatform>(() => import(_modNode)).pipe(
        Effect.map(({ NodeSocket }) =>
          Layer.effect(Cdp, Cdp.make()).pipe(
            Layer.provide(
              CdpConnection.layer(config, NodeSocket.layerWebSocketConstructor),
            ),
          ),
        ),
      ),
    );

  static readonly layerBun = (
    config: typeof CdpConfig.Type,
  ): Layer.Layer<Cdp, never, never> =>
    Layer.unwrap(
      Effect.promise<_BunPlatform>(() => import(_modBun)).pipe(
        Effect.map(({ BunSocket }) =>
          Layer.effect(Cdp, Cdp.make()).pipe(
            Layer.provide(
              CdpConnection.layer(config, BunSocket.layerWebSocketConstructor),
            ),
          ),
        ),
      ),
    );
}

export type { RawCdpEvent };
