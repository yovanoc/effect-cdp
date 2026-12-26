import { Deferred, Effect, Fiber, Result, Schema, Stream } from "effect";

import type { CdpService } from "../Cdp.js";
import { CdpDisconnected, CdpProtocolError } from "../errors.js";
import * as PageDomain from "../generated/Page.js";
import type { SessionId } from "../types.js";

export interface GotoOptions {
  readonly waitUntil?: "load" | "domcontentloaded";
}

const decodeLifecycleEvent = Schema.decodeUnknownResult(
  PageDomain.lifecycleEvent.params,
);
const decodeFrameNavigated = Schema.decodeUnknownResult(
  PageDomain.frameNavigated.params,
);

export const goto = Effect.fnUntraced(function* (
  cdp: CdpService,
  sessionId: SessionId,
  url: string,
  opts?: GotoOptions,
) {
  const session = cdp.session(sessionId);
  const expectedName =
    opts?.waitUntil === "domcontentloaded" ? "DOMContentLoaded" : "load";

  yield* session.send(PageDomain.enable, {});
  yield* session.send(PageDomain.setLifecycleEventsEnabled, { enabled: true });

  const navigation =
    yield* Deferred.make<typeof PageDomain.navigate.result.Type>();
  const waitForLoad = session.events.pipe(
    Stream.filterMap(
      (
        event,
      ): Result.Result<
        {
          readonly frameId: string;
          readonly loaderId: string;
          readonly name: string | undefined;
        },
        Schema.SchemaError | void
      > => {
        if (event.method === PageDomain.frameNavigated.method) {
          return decodeFrameNavigated(event.params).pipe(
            Result.map(({ frame }) => ({
              frameId: frame.id,
              loaderId: frame.loaderId,
              name: undefined,
            })),
          );
        }
        return event.method === PageDomain.lifecycleEvent.method
          ? decodeLifecycleEvent(event.params)
          : Result.failVoid;
      },
    ),
    Stream.filter(
      (event) => event.name === undefined || event.name === expectedName,
    ),
    Stream.mapAccumEffect(
      (): string | undefined => undefined,
      (activeLoader, event) =>
        Deferred.await(navigation).pipe(
          Effect.map(({ frameId, loaderId }) => {
            if (event.frameId !== frameId) return [activeLoader, []];
            if (event.name === undefined) {
              // Follow replacement commits only after seeing the requested document commit.
              return [
                activeLoader !== undefined || event.loaderId === loaderId
                  ? event.loaderId
                  : undefined,
                [],
              ];
            }
            return [
              activeLoader,
              event.loaderId === (activeLoader ?? loaderId) ? [event] : [],
            ];
          }),
        ),
    ),
    Stream.runHead,
    Effect.flatMap((event) =>
      event._tag === "Some"
        ? Effect.void
        : Effect.fail(new CdpDisconnected({ reason: "SocketClosed" })),
    ),
  );

  // Lifecycle events may precede the navigate reply that identifies their loader.
  const listener = yield* Effect.forkScoped(waitForLoad, {
    startImmediately: true,
  });
  const result = yield* session.send(PageDomain.navigate, { url });

  const errorText =
    result.errorText ||
    (result.isDownload ? "Navigation resulted in a download" : undefined);
  if (errorText !== undefined) {
    return yield* new CdpProtocolError({
      code: -1,
      message: errorText,
      method: PageDomain.navigate.method,
      sessionId,
    });
  }

  // Same-document navigations do not start a new load.
  if (result.loaderId === undefined) {
    return;
  }

  yield* Deferred.succeed(navigation, result);
  yield* Fiber.join(listener);
}, Effect.scoped);
