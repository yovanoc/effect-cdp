import { makeMethods } from "@effect/vitest";
import {
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Metric,
  Option,
  Schema,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vite-plus/test";

import { Cdp } from "../src/Cdp.js";
import { SessionId } from "../src/types.js";
import { makeTestSocket } from "./TestSocket.js";

const test = makeMethods(it);
const config = { webSocketDebuggerUrl: "ws://test", eventBufferSize: 16 };
const command = {
  method: "Runtime.example",
  params: Schema.Struct({}),
  result: Schema.Struct({ value: Schema.String }),
};
const sessionId = SessionId.makeUnsafe("session");
const result = { value: "✓" };
const reply = (id: number) => JSON.stringify({ id, result });
const noSession = (id: number) =>
  JSON.stringify({
    id,
    error: { code: -32001, message: "No session with given id" },
  });

const start = Effect.fnUntraced(function* (
  options?: Parameters<typeof makeTestSocket>[0],
  overrides?: Partial<CdpConfig>,
) {
  const transport = yield* makeTestSocket(options);
  const scope = yield* Scope.fork(yield* Effect.scope);
  const context = yield* Layer.buildWithScope(
    Cdp.layerWithSocket({ ...config, ...overrides }, transport.socket),
    scope,
  );
  const cdp = Context.get(context, Cdp);
  return { cdp, transport, closeScope: Scope.close(scope, Exit.void) };
});

type CdpConfig = Parameters<typeof Cdp.layerWithSocket>[0];

test.effect(
  "routes out-of-order replies and attributes protocol errors to the originating command",
  () =>
    Effect.gen(function* () {
      const { cdp, transport } = yield* start();
      const session = yield* cdp
        .session(sessionId)
        .send(command, {})
        .pipe(Effect.result, Effect.forkChild);
      const first = yield* transport.nextWrite;
      const root = yield* cdp.root.send(command, {}).pipe(Effect.forkChild);
      const second = yield* transport.nextWrite;
      expect(first).toEqual({ id: 1, method: command.method, sessionId });
      expect(second).toEqual({ id: 2, method: command.method });

      yield* transport.push(
        new TextEncoder().encode(reply(second.id)),
        JSON.stringify({
          id: first.id,
          method: "Not.theCommand",
          sessionId: "not-the-session",
          error: { code: -32601, message: "Method not found" },
        }),
      );
      expect(yield* Fiber.join(root)).toEqual(result);
      expect(yield* Fiber.join(session)).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "CdpProtocolError",
          method: command.method,
          sessionId,
          code: -32601,
          message: "Method not found",
        },
      });
    }),
);

test.effect(
  "ignores malformed frames silently, but reports invalid results for valid replies",
  () => {
    const logs: Array<unknown> = [];
    return Effect.gen(function* () {
      const { cdp, transport } = yield* start();
      const request = yield* cdp.root
        .send(command, {})
        .pipe(Effect.result, Effect.forkChild);
      const { id } = yield* transport.nextWrite;
      yield* transport.push(
        '{"secret": "do not log"',
        ...Array.from({ length: 9 }, () => '{"secret": "do not log"'),
        JSON.stringify({ id: id + 0.1, result }),
        JSON.stringify({ id, sessionId: 42, result }),
        JSON.stringify({ id, error: { code: "invalid", message: "bad" } }),
        JSON.stringify({
          id,
          result,
          error: { code: -1, message: "ambiguous" },
        }),
        new Uint8Array([0xe2]),
        JSON.stringify({ id, result: { value: 42 } }),
      );
      expect(yield* Fiber.join(request)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "CdpDecodeError" },
      });
      expect(logs).toEqual([]);
    }).pipe(
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => logs.push(message))]),
      ),
    );
  },
);

test.effect(
  "applies the default deadline to a blocked write and honors a longer override across write and reply",
  () =>
    Effect.gen(function* () {
      const { cdp, transport } = yield* start(
        { blockWrites: true },
        { defaultTimeout: Duration.millis(100) },
      );
      const session = cdp.session(sessionId);
      const timedOut = yield* session
        .send(command, {})
        .pipe(Effect.result, Effect.forkChild);
      const first = yield* transport.nextWrite;
      yield* TestClock.adjust("100 millis");
      expect(yield* Fiber.join(timedOut)).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "CdpTimeout",
          method: command.method,
          requestId: first.id,
          durationMs: 100,
        },
      });
      expect(yield* transport.nextInterruptedWrite).toBe(first.id);

      const overridden = yield* session
        .send(command, {}, { timeout: Duration.millis(200) })
        .pipe(Effect.result, Effect.forkChild);
      const second = yield* transport.nextWrite;
      yield* transport.push(noSession(first.id));
      yield* TestClock.adjust("150 millis");
      expect(overridden.pollUnsafe()).toBeUndefined();
      yield* transport.unblockWrites;
      yield* TestClock.adjust("50 millis");
      expect(yield* Fiber.join(overridden)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "CdpTimeout", requestId: second.id, durationMs: 200 },
      });
    }),
);

test.effect(
  "ignores late replies to interrupted commands without detaching other requests",
  () =>
    Effect.gen(function* () {
      const { cdp, transport } = yield* start({ blockWrites: true });
      const session = cdp.session(sessionId);
      const interrupted = yield* session
        .send(command, {})
        .pipe(Effect.forkChild);
      const first = yield* transport.nextWrite;
      yield* Fiber.interrupt(interrupted);
      expect(yield* transport.nextInterruptedWrite).toBe(first.id);

      const alive = yield* session.send(command, {}).pipe(Effect.forkChild);
      const second = yield* transport.nextWrite;
      yield* transport.unblockWrites;
      yield* transport.push(noSession(first.id), reply(second.id));
      expect(yield* Fiber.join(alive)).toEqual(result);
    }),
);

test.effect.each(["event", "reply"] as const)(
  "a detach %s drains only its session, even during blocked writes",
  (source) =>
    Effect.gen(function* () {
      const { cdp, transport } = yield* start({ blockWrites: true });
      const detached = yield* cdp
        .session(sessionId)
        .send(command, {})
        .pipe(Effect.result, Effect.forkChild);
      const first = yield* transport.nextWrite;
      const root = yield* cdp.root.send(command, {}).pipe(Effect.forkChild);
      const second = yield* transport.nextWrite;
      yield* transport.push(
        source === "reply"
          ? noSession(first.id)
          : JSON.stringify({
              method: "Target.detachedFromTarget",
              params: { sessionId },
            }),
      );
      expect(yield* Fiber.join(detached)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "CdpDisconnected", reason: "TargetDetached" },
      });
      expect(yield* transport.nextInterruptedWrite).toBe(first.id);
      yield* transport.unblockWrites;
      yield* transport.push(reply(second.id));
      expect(yield* Fiber.join(root)).toEqual(result);
    }),
);

test.effect(
  "retries failed reader opens but never reconnects or replays after a peer close",
  () =>
    Effect.gen(function* () {
      const { cdp, transport } = yield* start(
        { failedOpens: 1, blockWrites: true },
        { reconnect: { maxRetries: 2, baseDelay: Duration.millis(25) } },
      );
      const session = cdp.session(sessionId);
      const waiting = yield* session.events.pipe(
        Stream.runHead,
        Effect.forkChild,
      );
      const request = yield* session
        .send(command, {})
        .pipe(Effect.result, Effect.forkChild);
      expect(yield* transport.nextOpen).toBe(1);
      expect(yield* transport.nextRelease).toBe(1);
      expect(yield* transport.queuedWrites).toBe(0);
      yield* TestClock.adjust("25 millis");
      expect(yield* transport.nextOpen).toBe(2);
      const { id } = yield* transport.nextWrite;
      yield* transport.close;
      expect(yield* Fiber.join(request)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "CdpDisconnected", reason: "SocketClosed" },
      });
      expect(yield* transport.nextInterruptedWrite).toBe(id);
      expect(yield* Fiber.join(waiting)).toEqual(Option.none());
      expect(yield* Stream.runHead(session.events)).toEqual(Option.none());
      expect(yield* Effect.result(cdp.root.send(command, {}))).toMatchObject({
        _tag: "Failure",
        failure: { reason: "SocketClosed" },
      });
      yield* TestClock.adjust("1 second");
      expect(yield* transport.queuedOpens).toBe(0);
      expect(yield* transport.queuedWrites).toBe(0);
    }),
);

test.effect("stops after the configured initial retry limit", () =>
  Effect.gen(function* () {
    const { cdp, transport } = yield* start(
      { failedOpens: 3 },
      { reconnect: { maxRetries: 1, baseDelay: Duration.millis(25) } },
    );
    const request = yield* cdp.root
      .send(command, {})
      .pipe(Effect.result, Effect.forkChild);
    expect(yield* transport.nextOpen).toBe(1);
    expect(yield* transport.nextRelease).toBe(1);
    yield* TestClock.adjust("25 millis");
    expect(yield* transport.nextOpen).toBe(2);
    expect(yield* transport.nextRelease).toBe(2);
    expect(yield* Fiber.join(request)).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "CdpDisconnected", reason: "SocketClosed" },
    });
    yield* TestClock.adjust("1 second");
    expect(yield* transport.queuedOpens).toBe(0);
    expect(yield* transport.queuedWrites).toBe(0);
  }),
);

test.effect(
  "drains a blocked command before releasing the reader when the layer scope closes",
  () =>
    Effect.gen(function* () {
      const { cdp, transport, closeScope } = yield* start({
        blockWrites: true,
      });
      const request = yield* cdp.root
        .send(command, {})
        .pipe(Effect.result, Effect.forkChild);
      const { id } = yield* transport.nextWrite;
      yield* closeScope;
      expect(yield* Fiber.join(request)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "CdpDisconnected", reason: "ScopeFinalized" },
      });
      expect(yield* transport.nextInterruptedWrite).toBe(id);
      expect(yield* transport.nextRelease).toBe(1);
    }),
);

test.effect(
  "counts dropped events and drains the bounded backlog before ending streams",
  () =>
    Effect.gen(function* () {
      const { cdp, transport } = yield* start();
      const metric = Metric.counter("cdp_events_dropped_total");
      const before = yield* Metric.value(metric);
      const pull = yield* Stream.toPull(cdp.session(sessionId).events);
      const first = yield* Effect.forkChild(pull, { startImmediately: true });
      yield* transport.push(JSON.stringify({ method: "ready", sessionId }));
      yield* Fiber.join(first);
      const request = yield* cdp.root.send(command, {}).pipe(Effect.forkChild);
      const { id } = yield* transport.nextWrite;
      yield* transport.push(
        JSON.stringify({ method: "root.event" }),
        ...Array.from({ length: 18 }, (_, index) =>
          JSON.stringify({
            method: "session.event",
            params: { index },
            sessionId,
          }),
        ),
        reply(id),
      );
      expect(yield* Fiber.join(request)).toEqual(result);
      const after = yield* Metric.value(metric);
      expect(after.count - before.count).toBe(3);

      yield* transport.close;
      const sessionEvents = yield* Stream.fromPull(Effect.succeed(pull)).pipe(
        Stream.runCollect,
      );
      expect(sessionEvents.map((event) => event.params)).toEqual(
        Array.from({ length: 15 }, (_, index) => ({ index })),
      );
    }),
);
