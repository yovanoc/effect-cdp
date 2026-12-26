import { Effect, Fiber, Schema, Stream } from "effect";

import type { CdpService } from "../Cdp.js";
import * as Target from "../generated/Target.js";
import { SessionId } from "../types.js";

export interface AutoAttachOptions {
  readonly waitForDebuggerOnStart?: boolean;
}

export const attach = Effect.fnUntraced(function* (
  cdp: CdpService,
  targetId: string,
) {
  const response = yield* cdp.root.send(Target.attachToTarget, {
    targetId,
    flatten: true,
  });
  return SessionId.makeUnsafe(response.sessionId);
});

const decodeAttachedToTargetParams = Schema.decodeUnknownResult(
  Target.attachedToTarget.params,
);

export const autoAttach = Effect.fnUntraced(function* (
  cdp: CdpService,
  opts?: AutoAttachOptions,
) {
  const params = {
    autoAttach: true,
    waitForDebuggerOnStart: opts?.waitForDebuggerOnStart ?? false,
    flatten: true,
  };

  const subscribe = cdp.events.pipe(
    Stream.filter((event) => event.method === Target.attachedToTarget.method),
    Stream.filterMap((event) => decodeAttachedToTargetParams(event.params)),
    Stream.runForEach(({ sessionId }) =>
      cdp
        .session(SessionId.makeUnsafe(sessionId))
        .send(Target.setAutoAttach, params)
        .pipe(
          Effect.catchTag("CdpDisconnected", (error) =>
            error.reason === "TargetDetached"
              ? Effect.void
              : Effect.fail(error),
          ),
        ),
    ),
  );

  // Chromium can emit existing targets before acknowledging setAutoAttach.
  const listener = yield* Effect.forkScoped(subscribe, {
    startImmediately: true,
  });
  yield* cdp.root
    .send(Target.setAutoAttach, params)
    .pipe(Effect.onError(() => Fiber.interrupt(listener)));
});
