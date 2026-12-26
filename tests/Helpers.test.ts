import { it } from "@effect/vitest";
import { Effect, Fiber, Schema } from "effect";
import { expect } from "vite-plus/test";

import * as PageDomain from "../src/generated/Page.js";
import { Cdp, CdpConfig, SessionId } from "../src/index.js";
import * as Network from "../src/helpers/Network.js";
import * as Page from "../src/helpers/Page.js";
import * as Runtime from "../src/helpers/Runtime.js";
import * as Target from "../src/helpers/Target.js";
import { makeTestSocket } from "./TestSocket.js";

const sessionId = SessionId.makeUnsafe("page-session");
const url = "https://example.test/";
const config = CdpConfig.make({
  webSocketDebuggerUrl: "ws://test",
  eventBufferSize: 16,
});

const makeBrowser = Effect.gen(function* () {
  const peer = yield* makeTestSocket();
  return {
    layer: Cdp.layerWithSocket(config, peer.socket),
    command: peer.nextWrite,
    close: peer.close,
    send: (
      frame: Schema.JsonObject,
      ...rest: ReadonlyArray<Schema.JsonObject>
    ) =>
      peer.push(
        JSON.stringify(frame),
        ...rest.map((value) => JSON.stringify(value)),
      ),
  };
});

const withBrowser = Effect.fnUntraced(function* <A, E, R>(
  use: (browser: Effect.Success<typeof makeBrowser>) => Effect.Effect<A, E, R>,
) {
  const browser = yield* makeBrowser;
  return yield* use(browser).pipe(Effect.provide(browser.layer));
});

it.effect("reports the raw Runtime value when evaluation decoding fails", () =>
  withBrowser((browser) =>
    Effect.gen(function* () {
      const cdp = yield* Cdp;
      const evaluation = yield* Runtime.evaluate(
        cdp,
        sessionId,
        "42",
        Schema.String,
      ).pipe(Effect.flip, Effect.forkChild);
      const command = yield* browser.command;
      expect(command).toMatchObject({ method: "Runtime.evaluate", sessionId });
      yield* browser.send({
        id: command.id,
        result: { result: { type: "number", value: 42 } },
      });
      expect(yield* Fiber.join(evaluation)).toMatchObject({
        _tag: "CdpDecodeError",
        raw: "42",
      });
    }),
  ),
);

const attached = (child: string, parent?: string) => ({
  method: "Target.attachedToTarget",
  ...(parent === undefined ? {} : { sessionId: parent }),
  params: {
    sessionId: child,
    waitingForDebugger: true,
    targetInfo: {
      targetId: child,
      type: "page",
      title: "",
      url,
      attached: true,
      canAccessOpener: false,
    },
  },
});

it.effect(
  "recursively auto-attaches existing targets emitted before command replies",
  () =>
    withBrowser((browser) =>
      Effect.gen(function* () {
        const cdp = yield* Cdp;
        const attach = yield* Target.autoAttach(cdp, {
          waitForDebuggerOnStart: true,
        }).pipe(Effect.forkChild);
        const root = yield* browser.command;
        expect(root).toMatchObject({
          method: "Target.setAutoAttach",
          params: {
            autoAttach: true,
            flatten: true,
            waitForDebuggerOnStart: true,
          },
        });
        expect(root.sessionId).toBeUndefined();
        yield* browser.send(
          attached("transient-session"),
          attached(sessionId),
          {
            id: root.id,
            result: {},
          },
        );
        yield* Fiber.join(attach);

        const transient = yield* browser.command;
        expect(transient.sessionId).toBe("transient-session");
        yield* browser.send({
          id: transient.id,
          error: { code: -32001, message: "No session with given id" },
        });

        const child = yield* browser.command;
        expect(child).toMatchObject({
          method: root.method,
          params: root.params,
          sessionId,
        });
        yield* browser.send(attached("worker-session", sessionId), {
          id: child.id,
          result: {},
        });
        const worker = yield* browser.command;
        expect(worker).toMatchObject({
          method: root.method,
          params: root.params,
          sessionId: "worker-session",
        });
        yield* browser.send({ id: worker.id, result: {} });
      }),
    ),
);

it.effect(
  "waits for the requested lifecycle event even when it arrives before the navigation reply",
  () =>
    withBrowser((browser) =>
      Effect.gen(function* () {
        const cdp = yield* Cdp;
        const navigation = yield* Page.goto(cdp, sessionId, url, {
          waitUntil: "domcontentloaded",
        }).pipe(Effect.forkChild);
        const enable = yield* browser.command;
        expect(enable).toMatchObject({ method: "Page.enable", sessionId });
        yield* browser.send({ id: enable.id, result: {} });
        const lifecycle = yield* browser.command;
        expect(lifecycle).toMatchObject({
          method: "Page.setLifecycleEventsEnabled",
          sessionId,
          params: { enabled: true },
        });
        yield* browser.send({ id: lifecycle.id, result: {} });
        const navigate = yield* browser.command;
        expect(navigate).toMatchObject({
          method: "Page.navigate",
          sessionId,
          params: { url },
        });
        yield* browser.send(
          {
            method: "Page.lifecycleEvent",
            sessionId,
            params: {
              frameId: "frame",
              loaderId: "loader",
              name: "DOMContentLoaded",
              timestamp: 1,
            },
          },
          { id: navigate.id, result: { frameId: "frame", loaderId: "loader" } },
        );
        yield* Fiber.join(navigation);
      }),
    ),
);

it.effect(
  "ignores earlier and child-frame loads while waiting for a replacement document",
  () =>
    withBrowser((browser) =>
      Effect.gen(function* () {
        const cdp = yield* Cdp;
        const navigation = yield* Page.goto(cdp, sessionId, url).pipe(
          Effect.flip,
          Effect.forkChild,
        );
        const enable = yield* browser.command;
        yield* browser.send({ id: enable.id, result: {} });
        const lifecycle = yield* browser.command;
        yield* browser.send({ id: lifecycle.id, result: {} });
        const navigate = yield* browser.command;
        const commit = (loaderId: string, id = "frame") => ({
          method: PageDomain.frameNavigated.method,
          sessionId,
          params: {
            type: "Navigation",
            frame: {
              id,
              loaderId,
              url,
              domainAndRegistry: "example.test",
              securityOrigin: "https://example.test",
              mimeType: "text/html",
              secureContextType: "Secure",
              crossOriginIsolatedContextType: "NotIsolated",
              gatedAPIFeatures: [],
            },
          } satisfies typeof PageDomain.frameNavigated.params.Type,
        });
        const load = (loaderId: string, frameId = "frame") => ({
          method: PageDomain.lifecycleEvent.method,
          sessionId,
          params: { frameId, loaderId, name: "load", timestamp: 1 },
        });
        yield* browser.send(
          commit("earlier"),
          load("earlier"),
          commit("requested"),
          commit("replacement"),
          load("requested"),
          commit("child-loader", "child"),
          load("child-loader", "child"),
          {
            id: navigate.id,
            result: { frameId: "frame", loaderId: "requested" },
          },
        );
        yield* browser.close;
        expect(yield* Fiber.join(navigation)).toMatchObject({
          _tag: "CdpDisconnected",
          reason: "SocketClosed",
        });
      }),
    ),
);

it.effect("finishes same-document navigations without a new load event", () =>
  withBrowser((browser) =>
    Effect.gen(function* () {
      const cdp = yield* Cdp;
      const navigation = yield* Page.goto(cdp, sessionId, `${url}#anchor`).pipe(
        Effect.forkChild,
      );
      const enable = yield* browser.command;
      yield* browser.send({ id: enable.id, result: {} });
      const lifecycle = yield* browser.command;
      yield* browser.send({ id: lifecycle.id, result: {} });
      const navigate = yield* browser.command;
      expect(navigate.method).toBe("Page.navigate");
      yield* browser.send({ id: navigate.id, result: { frameId: "frame" } });
      yield* Fiber.join(navigation);
    }),
  ),
);

it.effect("keeps a network response emitted while enabling the domain", () =>
  withBrowser((browser) =>
    Effect.gen(function* () {
      const cdp = yield* Cdp;
      const matching = /example\.test/g;
      const wait = yield* Network.waitForResponse(
        cdp,
        sessionId,
        matching,
      ).pipe(Effect.forkChild);
      const enable = yield* browser.command;
      expect(enable).toMatchObject({ method: "Network.enable", sessionId });
      const response = {
        url,
        status: 200,
        statusText: "OK",
        headers: {},
        mimeType: "text/plain",
        charset: "utf-8",
        connectionReused: false,
        connectionId: 1,
        encodedDataLength: 0,
        securityState: "secure",
      };
      const params = {
        requestId: "request",
        loaderId: "loader",
        timestamp: 1,
        type: "Document",
        hasExtraInfo: false,
        response,
      } satisfies Schema.Json;
      yield* browser.send(
        { method: "Network.responseReceived", sessionId, params },
        { id: enable.id, result: {} },
      );
      expect(yield* Fiber.join(wait)).toEqual(response);
      expect(matching.lastIndex).toBe(0);
    }),
  ),
);

it.effect("keeps a network request emitted while enabling the domain", () =>
  withBrowser((browser) =>
    Effect.gen(function* () {
      const cdp = yield* Cdp;
      const wait = yield* Network.waitForRequest(cdp, sessionId, url).pipe(
        Effect.forkChild,
      );
      const enable = yield* browser.command;
      expect(enable).toMatchObject({ method: "Network.enable", sessionId });
      const request = {
        url,
        method: "GET",
        headers: {},
        initialPriority: "High",
        referrerPolicy: "no-referrer",
      };
      const params = {
        requestId: "request",
        loaderId: "loader",
        documentURL: url,
        request,
        timestamp: 1,
        wallTime: 1,
        redirectHasExtraInfo: false,
        initiator: { type: "other" },
      };
      yield* browser.send(
        { method: "Network.requestWillBeSent", sessionId, params },
        { id: enable.id, result: {} },
      );
      expect(yield* Fiber.join(wait)).toEqual(request);
    }),
  ),
);
