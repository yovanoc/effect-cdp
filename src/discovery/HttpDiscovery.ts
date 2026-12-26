import { Cause, Context, Effect, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientResponse,
} from "effect/http";

import type { CdpConfig } from "../CdpConfig.js";
import { CdpDecodeError } from "../errors.js";
import type { TargetId } from "../types.js";

export const CdpVersionInfo = Schema.Struct({
  Browser: Schema.String,
  "Protocol-Version": Schema.String,
  "User-Agent": Schema.String,
  "V8-Version": Schema.optional(Schema.String),
  "WebKit-Version": Schema.optional(Schema.String),
  webSocketDebuggerUrl: Schema.optional(Schema.String),
}).annotate({
  identifier: "CdpVersionInfo",
});

export type CdpVersionInfo = typeof CdpVersionInfo.Type;

export const CdpTargetInfo = Schema.Struct({
  description: Schema.String,
  devtoolsFrontendUrl: Schema.String,
  id: Schema.String,
  title: Schema.String,
  type: Schema.String,
  url: Schema.String,
  webSocketDebuggerUrl: Schema.optional(Schema.String),
}).annotate({
  identifier: "CdpTargetInfo",
});

export type CdpTargetInfo = typeof CdpTargetInfo.Type;

const CdpTargetInfoArray = Schema.Array(CdpTargetInfo).annotate({
  identifier: "CdpTargetInfoArray",
});

const deriveHttpBase = (webSocketDebuggerUrl: string): string => {
  const url = URL.parse(webSocketDebuggerUrl);
  if (url === null) {
    return webSocketDebuggerUrl;
  }
  const protocol = url.protocol === "wss:" ? "https:" : "http:";
  return `${protocol}//${url.host}`;
};

const decodeBody = <S extends Schema.Top>(schema: S) => {
  const decode = Schema.decodeEffect(Schema.fromJsonString(schema));
  return (response: HttpClientResponse.HttpClientResponse) =>
    response.text.pipe(
      Effect.flatMap((raw) =>
        decode(raw).pipe(
          Effect.mapError(
            (error) =>
              new CdpDecodeError({
                raw,
                parseError: Cause.pretty(Cause.fail(error)),
              }),
          ),
        ),
      ),
    );
};

type DiscoveryError = CdpDecodeError | HttpClientError.HttpClientError;

export class HttpDiscovery extends Context.Service<
  HttpDiscovery,
  {
    readonly version: Effect.Effect<CdpVersionInfo, DiscoveryError>;
    readonly list: Effect.Effect<ReadonlyArray<CdpTargetInfo>, DiscoveryError>;
    readonly newTab: (
      url?: string,
    ) => Effect.Effect<CdpTargetInfo, DiscoveryError>;
    readonly close: (
      targetId: TargetId,
    ) => Effect.Effect<void, HttpClientError.HttpClientError>;
  }
>()("effect-cdp/discovery/HttpDiscovery") {
  static readonly make = Effect.fnUntraced(function* (
    config: typeof CdpConfig.Type,
  ) {
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.filterStatusOk,
    );
    const baseUrl = deriveHttpBase(config.webSocketDebuggerUrl);

    return HttpDiscovery.of({
      version: client
        .get(`${baseUrl}/json/version`)
        .pipe(
          Effect.flatMap(decodeBody(CdpVersionInfo)),
          Effect.withSpan("HttpDiscovery.version"),
        ),
      list: client
        .get(`${baseUrl}/json/list`)
        .pipe(
          Effect.flatMap(decodeBody(CdpTargetInfoArray)),
          Effect.withSpan("HttpDiscovery.list"),
        ),
      newTab: Effect.fn("HttpDiscovery.newTab")((url?: string) =>
        client
          .put(
            url === undefined
              ? `${baseUrl}/json/new`
              : `${baseUrl}/json/new?${encodeURIComponent(url)}`,
          )
          .pipe(Effect.flatMap(decodeBody(CdpTargetInfo))),
      ),
      close: Effect.fn("HttpDiscovery.close")((targetId: TargetId) =>
        client
          .get(`${baseUrl}/json/close/${encodeURIComponent(targetId)}`)
          .pipe(Effect.asVoid),
      ),
    });
  });

  static readonly layer = (
    config: typeof CdpConfig.Type,
  ): Layer.Layer<HttpDiscovery> =>
    Layer.effect(HttpDiscovery, HttpDiscovery.make(config)).pipe(
      Layer.provide(FetchHttpClient.layer),
    );
}
