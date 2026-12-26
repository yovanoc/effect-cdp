#!/usr/bin/env bun
import { BunRuntime } from "@effect/platform-bun";
import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  Metric,
  Option,
  Result,
  Schema,
  Stream,
} from "effect";
import assert from "node:assert/strict";

import { Cdp, type RawCdpEvent } from "../src/Cdp.js";
import {
  HttpDiscovery,
  type CdpTargetInfo,
} from "../src/discovery/HttpDiscovery.js";
import { CdpDisconnected, CdpTimeout } from "../src/errors.js";
import * as RuntimeDomain from "../src/generated/Runtime.js";
import * as TargetDomain from "../src/generated/Target.js";
import * as DOM from "../src/helpers/DOM.js";
import * as Page from "../src/helpers/Page.js";
import * as Runtime from "../src/helpers/Runtime.js";
import * as Target from "../src/helpers/Target.js";
import { type SessionId, TargetId } from "../src/types.js";
import { launchChrome } from "../tests/Chrome.js";

const args = process.argv.slice(2);
const flag = (prefix: string) =>
  args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
const mode = flag("--test-") ?? "default";
const host = flag("--host=");
const binary = flag("--chromium-path=");

const buttonPage = `data:text/html,${encodeURIComponent(
  `<title>smoke</title><button id="button" onclick="document.title='clicked'">Click</button>`,
)}`;
const decodeConsole = Schema.decodeUnknownOption(
  Schema.Struct({
    args: Schema.Array(Schema.Struct({ value: Schema.optional(Schema.Json) })),
  }),
);

const consoleValues = (events: Stream.Stream<RawCdpEvent>) =>
  events.pipe(
    Stream.filter(
      (event) => event.method === RuntimeDomain.consoleAPICalled.method,
    ),
    Stream.map((event) => {
      const decoded = decodeConsole(event.params);
      return decoded._tag === "Some" ? decoded.value.args[0]?.value : undefined;
    }),
  );

const pendingEvaluation = Effect.fnUntraced(function* (sessionId: SessionId) {
  const cdp = yield* Cdp;
  const session = cdp.session(sessionId);
  yield* session.send(RuntimeDomain.enable, {});
  const started = yield* consoleValues(session.events).pipe(
    Stream.filter((value) => value === "evaluation started"),
    Stream.take(1),
    Stream.runDrain,
    Effect.forkChild({ startImmediately: true }),
  );
  const pending = yield* session
    .send(RuntimeDomain.evaluate, {
      expression: "new Promise(() => console.log('evaluation started'))",
      awaitPromise: true,
    })
    .pipe(Effect.result, Effect.forkScoped);
  yield* Fiber.join(started);
  return pending;
});

const run = Effect.fnUntraced(function* (
  targetId: string,
  closeChrome: (() => Promise<void>) | undefined,
) {
  const cdp = yield* Cdp;
  const id = yield* Target.attach(cdp, targetId);
  const session = cdp.session(id);

  switch (mode) {
    case "default": {
      yield* Page.goto(cdp, id, buttonPage);
      const button = yield* DOM.querySelector(cdp, id, "#button");
      yield* DOM.click(cdp, id, button);
      assert.equal(
        yield* Runtime.evaluate(cdp, id, "document.title", Schema.String),
        "clicked",
      );
      break;
    }
    case "timeout": {
      const result = yield* session
        .send(
          RuntimeDomain.evaluate,
          {
            expression: "new Promise(() => {})",
            awaitPromise: true,
          },
          { timeout: Duration.millis(200) },
        )
        .pipe(Effect.result);
      assert.ok(
        Result.isFailure(result) && result.failure instanceof CdpTimeout,
      );
      assert.equal(result.failure.durationMs, 200);
      assert.equal(yield* Runtime.evaluate(cdp, id, "1 + 1", Schema.Finite), 2);
      break;
    }
    case "detach":
    case "disconnect": {
      const pending = yield* pendingEvaluation(id);
      if (mode === "detach") {
        yield* cdp.root.send(TargetDomain.detachFromTarget, { sessionId: id });
      } else {
        assert.ok(closeChrome);
        yield* Effect.promise(closeChrome);
      }
      const result = yield* Fiber.join(pending);
      assert.ok(
        Result.isFailure(result) && result.failure instanceof CdpDisconnected,
      );
      assert.equal(
        result.failure.reason,
        mode === "detach" ? "TargetDetached" : "SocketClosed",
      );
      if (mode === "detach") {
        const attached = yield* Target.attach(cdp, targetId);
        assert.equal(
          yield* Runtime.evaluate(cdp, attached, "1", Schema.Finite),
          1,
        );
      }
      break;
    }
    case "backpressure": {
      yield* session.send(RuntimeDomain.enable, {});
      const metric = Metric.counter("cdp_events_dropped_total");
      const before = yield* Metric.value(metric);
      const received = yield* Deferred.make<void>();
      yield* consoleValues(session.events).pipe(
        Stream.runForEach(() =>
          Deferred.succeed(received, undefined).pipe(
            Effect.andThen(Effect.never),
          ),
        ),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Runtime.evaluate(
        cdp,
        id,
        "console.log('started'); true",
        Schema.Boolean,
      );
      yield* Deferred.await(received);
      yield* Runtime.evaluate(
        cdp,
        id,
        "for (let i = 0; i < 500; i++) console.log(i); true",
        Schema.Boolean,
      );
      const after = yield* Metric.value(metric);
      assert.ok(
        after.count > before.count,
        "expected the slow subscriber to cause event drops",
      );
      break;
    }
    case "multi-session": {
      yield* Effect.acquireUseRelease(
        cdp.root.send(TargetDomain.createTarget, { url: "about:blank" }),
        Effect.fnUntraced(function* ({ targetId: otherTarget }) {
          const other = yield* Target.attach(cdp, otherTarget);
          const otherSession = cdp.session(other);
          assert.notEqual(id, other);
          yield* session.send(RuntimeDomain.enable, {});
          yield* otherSession.send(RuntimeDomain.enable, {});

          const first = yield* consoleValues(session.events).pipe(
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );
          const second = yield* consoleValues(otherSession.events).pipe(
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Runtime.evaluate(
            cdp,
            id,
            "console.log('first'); true",
            Schema.Boolean,
          );
          yield* Runtime.evaluate(
            cdp,
            other,
            "console.log('second'); true",
            Schema.Boolean,
          );
          assert.equal(
            Option.getOrUndefined(yield* Fiber.join(first)),
            "first",
          );
          assert.equal(
            Option.getOrUndefined(yield* Fiber.join(second)),
            "second",
          );
        }),
        ({ targetId: otherTarget }) =>
          cdp.root
            .send(TargetDomain.closeTarget, { targetId: otherTarget })
            .pipe(Effect.asVoid),
      );
      break;
    }
    default:
      assert.fail(`unknown smoke mode: ${mode}`);
  }
});

const main = Effect.gen(function* () {
  const chrome =
    host === undefined || mode === "disconnect"
      ? yield* Effect.acquireRelease(
          Effect.promise(() => launchChrome(binary)),
          (browser) => Effect.promise(browser.close),
        )
      : undefined;
  const bootstrap = {
    webSocketDebuggerUrl:
      chrome?.webSocketDebuggerUrl ??
      new URL(host ?? "").origin.replace(/^http/, "ws"),
    eventBufferSize: 64,
  };
  yield* Effect.gen(function* () {
    const discovery = yield* HttpDiscovery;
    const version = yield* discovery.version;
    assert.ok(
      version.webSocketDebuggerUrl,
      "Chrome did not advertise a browser WebSocket endpoint",
    );
    const config = {
      ...bootstrap,
      webSocketDebuggerUrl: version.webSocketDebuggerUrl,
    };
    yield* Effect.acquireUseRelease(
      discovery.newTab("about:blank"),
      Effect.fnUntraced(function* (tab: CdpTargetInfo) {
        if (mode === "discovery") {
          assert.ok(version.Browser && version["Protocol-Version"]);
          assert.ok((yield* discovery.list).some(({ id }) => id === tab.id));
        } else {
          yield* run(tab.id, chrome?.close).pipe(
            Effect.provide(Cdp.layerBun(config)),
            Effect.scoped,
          );
        }
      }),
      (tab) =>
        mode === "disconnect"
          ? Effect.void
          : discovery.close(TargetId.makeUnsafe(tab.id)),
    );
  }).pipe(
    Effect.provide(HttpDiscovery.layer(bootstrap)),
    Effect.timeout("25 seconds"),
  );
  yield* Effect.log(`OK ${mode}`);
}).pipe(Effect.scoped);

BunRuntime.runMain(main);
