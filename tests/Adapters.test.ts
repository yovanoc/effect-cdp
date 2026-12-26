import { makeMethods } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { WebSocketServer } from "ws";
import { Cdp } from "../src/Cdp.js";
import { HttpDiscovery } from "../src/discovery/HttpDiscovery.js";
import {
  layerCloudflare,
  layerWithAuthHeaders,
} from "../src/layers/AuthWebSocket.js";
import { TargetId } from "../src/types.js";

const test = makeMethods(it);

const command = {
  method: "Browser.getVersion",
  params: Schema.Struct({}),
  result: Schema.Struct({ product: Schema.String }),
};
const result = { product: "test-browser" };
const config = (webSocketDebuggerUrl: string) => ({
  webSocketDebuggerUrl,
  eventBufferSize: 16,
});
const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ id: Schema.Int, method: Schema.String }),
  ),
);
const reply = (data: string) => {
  const request = decodeRequest(data);
  expect(request.method).toBe(command.method);
  return JSON.stringify({ id: request.id, result });
};

afterEach(() => vi.unstubAllGlobals());

test.effect(
  "discovery preserves malformed JSON and reports failed HTTP statuses",
  () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("not json"))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const tabUrl = "https://example.invalid/?one=two&hash=#tab";

    return Effect.gen(function* () {
      const discovery = yield* HttpDiscovery;
      const badJson = yield* Effect.flip(discovery.newTab(tabUrl));
      const notFound = yield* Effect.flip(
        discovery.close(TargetId.makeUnsafe("missing")),
      );

      expect(badJson).toMatchObject({
        _tag: "CdpDecodeError",
        raw: "not json",
      });
      expect(notFound).toMatchObject({
        _tag: "HttpClientError",
        response: { status: 404 },
      });
      expect(fetch).toHaveBeenNthCalledWith(
        1,
        new URL(`https://cdp.invalid/json/new?${encodeURIComponent(tabUrl)}`),
        expect.objectContaining({ method: "PUT" }),
      );
      expect(fetch).toHaveBeenNthCalledWith(
        2,
        new URL("https://cdp.invalid/json/close/missing"),
        expect.objectContaining({ method: "GET" }),
      );
    }).pipe(
      Effect.provide(
        HttpDiscovery.layer(config("wss://cdp.invalid/devtools/browser/id")),
      ),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
  },
);

test.live(
  "Node's optional ws client sends auth headers and completes a CDP round trip",
  () =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.sync(() => new WebSocketServer({ host: "127.0.0.1", port: 0 })),
        (server) =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                for (const peer of server.clients) peer.terminate();
                server.close(() => resolve());
              }),
          ),
      );
      yield* Effect.promise(() => once(server, "listening"));
      const address = server.address();
      if (!address || typeof address === "string")
        return yield* Effect.fail("Expected a TCP listen address");
      const auth = vi.fn();
      server.on("connection", (peer, request) => {
        auth(request.headers.authorization);
        peer.on("message", (data) => {
          if (Buffer.isBuffer(data)) peer.send(reply(data.toString("utf8")));
          else peer.close(1003);
        });
      });

      const actual = yield* Cdp.use((cdp) => cdp.send(command, {})).pipe(
        Effect.provide(
          layerWithAuthHeaders(config(`ws://127.0.0.1:${address.port}`), {
            Authorization: "fixture",
          }),
        ),
      );
      expect(auth).toHaveBeenCalledWith("fixture");
      expect(actual).toEqual(result);
    }).pipe(Effect.scoped),
);

class WorkersWebSocket extends EventTarget {
  readyState = 0;
  accept = vi.fn(() => {
    this.readyState = 1;
  });
  send(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data: reply(data) }));
  }
  close = vi.fn(() => {
    this.readyState = 3;
  });
}

for (const [from, to] of [
  ["ws", "http"],
  ["wss", "https"],
]) {
  test.effect(
    `Workers upgrades ${from} using ${to} fetch and closes the socket`,
    () => {
      const socket = new WorkersWebSocket();
      const response = Object.defineProperty(
        Object.assign(new Response(), { webSocket: socket }),
        "status",
        { value: 101 },
      );
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(response);
      vi.stubGlobal("fetch", fetch);

      return Effect.gen(function* () {
        const actual = yield* Cdp.use((cdp) => cdp.send(command, {})).pipe(
          Effect.provide(
            layerCloudflare(
              config(`${from}://cdp.invalid/devtools/browser/id?q=1`),
              {
                Authorization: "fixture",
                upgrade: "not-websocket",
              },
            ),
          ),
        );
        expect(actual).toEqual(result);
        expect(fetch).toHaveBeenCalledExactlyOnceWith(
          new URL(`${to}://cdp.invalid/devtools/browser/id?q=1`),
          expect.objectContaining({
            redirect: "manual",
            signal: expect.any(AbortSignal),
          }),
        );
        expect(
          Object.fromEntries(new Headers(fetch.mock.calls[0]?.[1]?.headers)),
        ).toEqual({
          authorization: "fixture",
          upgrade: "websocket",
        });
        expect(socket.accept).toHaveBeenCalledTimes(1);
        expect(socket.close).toHaveBeenCalledWith(1000);
      });
    },
  );
}

test.effect.each([
  new Response("no", { status: 403 }),
  Object.defineProperty(new Response(), "status", { value: 101 }),
])(
  "Workers reports a response without an upgraded socket as a typed open error (%#)",
  (response) => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>().mockResolvedValue(response),
    );
    return Effect.gen(function* () {
      const error = yield* Cdp.use(() => Effect.void).pipe(
        Effect.provide(
          layerCloudflare(config("wss://cdp.invalid/devtools/browser/id"), {}),
        ),
        Effect.flip,
      );
      expect(error).toMatchObject({
        _tag: "SocketOpenError",
        status: response.status,
      });
    });
  },
);
