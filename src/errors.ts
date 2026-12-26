import { Cause, Schema } from "effect";

import { CdpRequestId, SessionId } from "./types.js";

// Keep these published error types structural so existing callers stay compatible.
export class CdpDisconnected extends Schema.TaggedError<CdpDisconnected, {}>()(
  "CdpDisconnected",
  {
    reason: Schema.Literals([
      "SocketClosed",
      "ScopeFinalized",
      "TargetDetached",
      "PeerKilled",
    ]),
  },
) {}

export class CdpTimeout extends Schema.TaggedError<CdpTimeout, {}>()(
  "CdpTimeout",
  {
    method: Schema.String,
    requestId: CdpRequestId,
    durationMs: Schema.Finite,
  },
) {}

export class CdpDecodeError extends Schema.TaggedError<CdpDecodeError, {}>()(
  "CdpDecodeError",
  {
    raw: Schema.String,
    parseError: Schema.String,
  },
) {}

export const decodeError =
  (raw: unknown) =>
  (error: Schema.SchemaError): CdpDecodeError => {
    let rendered: string;
    try {
      rendered = JSON.stringify(raw) ?? String(raw);
    } catch {
      rendered = "<unserializable>";
    }
    return new CdpDecodeError({
      raw: rendered,
      parseError: Cause.pretty(Cause.fail(error)),
    });
  };

export class CdpProtocolError extends Schema.TaggedError<
  CdpProtocolError,
  {}
>()("CdpProtocolError", {
  code: Schema.Int,
  message: Schema.String,
  method: Schema.String,
  sessionId: Schema.optional(SessionId),
}) {}
