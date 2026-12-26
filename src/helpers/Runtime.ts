import { Effect, Schema } from "effect";

import type { CdpService } from "../Cdp.js";
import { CdpProtocolError, decodeError } from "../errors.js";
import * as Runtime from "../generated/Runtime.js";
import type { SessionId } from "../types.js";

export interface EvaluateOptions {
  readonly returnByValue?: boolean;
}

export const evaluate = Effect.fnUntraced(function* <A, I>(
  cdp: CdpService,
  sessionId: SessionId,
  expression: string,
  schema: Schema.Codec<A, I, never, never>,
  opts?: EvaluateOptions,
) {
  const response = yield* cdp.session(sessionId).send(Runtime.evaluate, {
    expression,
    returnByValue: opts?.returnByValue ?? true,
  });

  if (response.exceptionDetails !== undefined) {
    return yield* new CdpProtocolError({
      code: -32000,
      message: response.exceptionDetails.text,
      method: "Runtime.evaluate",
    });
  }

  const value = response.result.value;
  return yield* Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(decodeError(value)),
  );
});
