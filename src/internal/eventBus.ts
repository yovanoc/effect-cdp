import { Effect, Exit, Metric, PubSub, Schema, Stream } from "effect";
import type { Take } from "effect";

import { SessionId } from "../types.js";

export const RawCdpEvent = Schema.Struct({
  method: Schema.String,
  params: Schema.Json,
  sessionId: Schema.optional(SessionId),
}).annotate({ identifier: "RawCdpEvent" });

export type RawCdpEvent = typeof RawCdpEvent.Type;

const droppedCounter = Metric.counter("cdp_events_dropped_total");

export const makeEventBus = Effect.fnUntraced(function* (
  eventBufferSize: number,
) {
  const pubsub = yield* Effect.acquireRelease(
    PubSub.dropping<Take.Take<RawCdpEvent, never>>(eventBufferSize),
    (pubsub) => PubSub.end(pubsub, Exit.void),
  );
  const publish = Effect.fnUntraced(function* (event: RawCdpEvent) {
    if (!(yield* PubSub.publish(pubsub, [event]))) {
      yield* Metric.update(droppedCounter, 1);
    }
  });

  return {
    publish,
    subscribe: Stream.fromPubSubTake(pubsub),
    end: PubSub.end(pubsub, Exit.void),
  };
});

export type EventBus = Effect.Success<ReturnType<typeof makeEventBus>>;
