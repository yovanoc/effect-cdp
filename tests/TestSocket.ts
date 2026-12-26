import { Effect, Latch, Queue, Schema } from "effect";
import type { NonEmptyReadonlyArray } from "effect/Array";
import { Socket } from "effect/socket";

const decodeWrite = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Int,
      method: Schema.String,
      params: Schema.optionalKey(Schema.Json),
      sessionId: Schema.optionalKey(Schema.String),
    }),
  ),
);

type Frame = string | Uint8Array;

export const makeTestSocket = Effect.fnUntraced(function* (options?: {
  readonly failedOpens?: number;
  readonly blockWrites?: boolean;
}) {
  const incoming = yield* Queue.unbounded<
    NonEmptyReadonlyArray<Frame>,
    Socket.SocketError
  >();
  const outgoing =
    yield* Queue.unbounded<Effect.Success<ReturnType<typeof decodeWrite>>>();
  const opens = yield* Queue.unbounded<number>();
  const releases = yield* Queue.unbounded<number>();
  const interruptedWrites = yield* Queue.unbounded<number>();
  const opened = yield* Latch.make();
  const writable = yield* Latch.make(!options?.blockWrites);
  const close = Queue.fail(
    incoming,
    new Socket.SocketError({
      reason: new Socket.SocketCloseError({ code: 1000 }),
    }),
  );
  let attempts = 0;

  const write = Effect.fnUntraced(function* (chunk: Frame | Socket.CloseEvent) {
    if (chunk instanceof Socket.CloseEvent) {
      yield* close;
      return;
    }
    yield* opened.await;
    const request = yield* decodeWrite(
      typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
    ).pipe(Effect.catchTag("SchemaError", Effect.die));
    yield* Queue.offer(outgoing, request);
    yield* writable.await.pipe(
      Effect.onInterrupt(() => Queue.offer(interruptedWrites, request.id)),
    );
  });

  const socket = Socket.make({
    reader: Effect.gen(function* () {
      const attempt = ++attempts;
      const failed = attempt <= (options?.failedOpens ?? 0);
      yield* Effect.addFinalizer(() =>
        failed
          ? Queue.offer(releases, attempt)
          : close.pipe(Effect.andThen(Queue.offer(releases, attempt))),
      );
      yield* Queue.offer(opens, attempt);
      if (failed) {
        return yield* new Socket.SocketError({
          reason: new Socket.SocketOpenError({
            kind: "Unknown",
            cause: "test handshake failed",
          }),
        });
      }
      yield* opened.open;
      return {
        pull: Queue.take(incoming),
        upgrade: Socket.SocketUpgradeError.unsupported,
      };
    }),
    writer: Effect.succeed({
      write,
      writeAll: (chunks) => Effect.forEach(chunks, write, { discard: true }),
    }),
  });

  return {
    socket: Effect.succeed(socket),
    push: (...frames: NonEmptyReadonlyArray<Frame>) =>
      Queue.offer(incoming, frames),
    close,
    nextWrite: Queue.take(outgoing),
    queuedWrites: Queue.size(outgoing),
    nextOpen: Queue.take(opens),
    queuedOpens: Queue.size(opens),
    nextRelease: Queue.take(releases),
    nextInterruptedWrite: Queue.take(interruptedWrites),
    unblockWrites: writable.open,
  };
});
