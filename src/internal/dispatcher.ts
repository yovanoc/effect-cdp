import { Effect, Option, Schema, Stream } from "effect";
import type { Socket } from "effect/socket";

import { CdpRequestId, SessionId } from "../types.js";
import type { EventBus } from "./eventBus.js";
import type { Pending } from "./pending.js";

const decodeFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optionalKey(CdpRequestId),
      method: Schema.optionalKey(Schema.String),
      sessionId: Schema.optionalKey(SessionId),
      params: Schema.optionalKey(Schema.Json),
      result: Schema.optionalKey(Schema.Json),
      error: Schema.optionalKey(
        Schema.Struct({ code: Schema.Int, message: Schema.String }),
      ),
    }).annotate({ identifier: "CdpFrame" }),
  ),
);
const isRecord = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const runDispatcher = (
  reader: Socket.Reader,
  eventBus: EventBus,
  pending: Pending,
) => {
  const decoder = new TextDecoder("utf-8", { fatal: true });

  const decodeText = (chunk: Uint8Array) => {
    try {
      return decoder.decode(chunk);
    } catch {
      return undefined;
    }
  };

  const routeFrame = Effect.fnUntraced(function* (chunk: string | Uint8Array) {
    const raw = typeof chunk === "string" ? chunk : decodeText(chunk);
    if (raw === undefined) return;
    const parsed = decodeFrame(raw);
    if (Option.isNone(parsed)) return;

    const { id, method, params, sessionId, error, result } = parsed.value;
    if (id !== undefined) {
      if (result !== undefined && error === undefined) {
        pending.respond(id, { result: result ?? {} });
      } else if (result === undefined && error !== undefined) {
        pending.respond(id, { error });
      }
      return;
    }

    if (method === undefined || error !== undefined || result !== undefined)
      return;
    if (method === "Target.detachedFromTarget") {
      const detached = isRecord(params) ? params["sessionId"] : undefined;
      const detachedSessionId =
        typeof detached === "string"
          ? SessionId.makeUnsafe(detached)
          : sessionId;
      if (detachedSessionId !== undefined)
        pending.drainSession(detachedSessionId);
    }
    yield* eventBus.publish({
      method,
      params: params === undefined ? {} : params,
      ...(sessionId === undefined ? {} : { sessionId }),
    });
  });

  return Stream.fromPull(Effect.succeed(reader.pull)).pipe(
    Stream.runForEach(routeFrame),
  );
};
