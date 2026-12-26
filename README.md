# effect-cdp

A typed [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/) client for Effect. The generated protocol covers 60 domains.

## Install

```sh
# Bun
bun add effect-cdp 'effect@^4.2.2' '@effect/platform-bun@^4.2.2'

# Node.js (26 or newer)
npm install effect-cdp 'effect@^4.2.2' '@effect/platform-node@^4.2.2'
```

The platform packages are optional peers: install the one for the layer you use. Import generated domains and helpers using extensionless subpaths, such as `effect-cdp/generated/Target`.

## Quickstart

Start Chrome with remote debugging enabled and a separate user data directory, then obtain the **browser** WebSocket URL from `http://127.0.0.1:9222/json/version`. Keep this endpoint private: anyone with access can control the browser.

```sh
# Example; use the Chrome executable on your system and a disposable profile.
chrome --headless --remote-debugging-port=9222 --user-data-dir="$(mktemp -d)"
```

In a second terminal, save this as `quickstart.ts` and run `bun quickstart.ts 'ws://127.0.0.1:9222/devtools/browser/<id>'`. It creates a tab, attaches to it, prints `42`, and attempts to close only that tab on completion or failure.

```typescript
import { Duration, Effect } from "effect";
import { Cdp, CdpConfig, SessionId } from "effect-cdp";
import * as Runtime from "effect-cdp/generated/Runtime";
import * as Target from "effect-cdp/generated/Target";

const endpoint = process.argv[2];
if (!endpoint) {
  console.error("Pass the browser WebSocket URL");
  process.exit(1);
}

const config = CdpConfig.make({
  webSocketDebuggerUrl: endpoint,
  eventBufferSize: 256,
  defaultTimeout: Duration.seconds(10),
});

const program = Effect.gen(function* () {
  const cdp = yield* Cdp;
  const { targetId } = yield* Effect.acquireRelease(
    cdp.root.send(Target.createTarget, { url: "about:blank" }),
    ({ targetId }) =>
      cdp.root.send(Target.closeTarget, { targetId }).pipe(Effect.ignore),
  );
  const { sessionId } = yield* cdp.root.send(Target.attachToTarget, {
    targetId,
    flatten: true,
  });
  const session = cdp.session(SessionId.makeUnsafe(sessionId));
  const { result } = yield* session.send(Runtime.evaluate, {
    expression: "6 * 7",
    returnByValue: true,
  });
  return result.value;
}).pipe(Effect.scoped, Effect.provide(Cdp.layerBun(config)));

const value = await Effect.runPromise(program);
console.log(value);
```

For Node.js use `Cdp.layerNode(config)` instead and run the TypeScript with your preferred TypeScript runner.

## Connections and errors

- `defaultTimeout` is optional; without it commands have no timeout. Pass `{ timeout: Duration.seconds(5) }` as the third argument to `send` to override it for one command. The timeout covers writing and waiting for the response.
- `reconnect: { maxRetries, baseDelay }` retries opening the initial reader with exponential backoff. It does not reconnect after an established reader ends or replay commands. In-flight commands fail on disconnect; create a new connection and decide explicitly whether retrying a command is safe.
- Events are streams with a dropping buffer. When full, events are dropped and `cdp_events_dropped_total` is incremented; consume promptly or increase `eventBufferSize`.
- Command failures are typed: `CdpDisconnected`, `CdpTimeout`, `CdpDecodeError`, and `CdpProtocolError`. Use `Effect.catchTag` to handle them.

For proxies requiring handshake headers on Node or Bun, install the optional `ws` peer (`bun add ws` or `npm install ws`) and use `layerWithAuthHeaders(config, headers)` from `effect-cdp`. Its layer can fail with `WebSocketDependencyMissing` if `ws` cannot be loaded; import that error from `effect-cdp/layers/AuthWebSocket` if needed. Keep credentials outside source code.

Cloudflare Workers can use `layerCloudflare(config, headers)` instead, without `ws`. It uses the Workers-specific `fetch` WebSocket upgrade and can fail with `Socket.SocketOpenError` from `effect/socket` on an invalid URL, failed upgrade, or failed socket acceptance. This adapter requires a runtime supporting that upgrade; it is not a generic Node/Bun WebSocket implementation.

## Development

Use the pinned Bun version (`bun@1.5.0`). Installation runs `effect-tsgo patch` for TypeScript, Oxlint and TSRS. Both `vp check` and `bun run check` enforce the strict `effecttsgo` preset alongside `@enfect/oxlint`.

```sh
bun install --frozen-lockfile
bun run build
bun run check
bun run ts:check
bun run test:unit
bun run codegen          # regenerate protocol sources
bun run check-codegen    # verify generated sources
CHROME_PATH=/path/to/chrome bun run test:integration
bun run test:coverage    # both suites; 80% minimum for handwritten library code
bun run smoke            # exercise the Bun layer with local Chrome
```

Integration tests launch local Chrome; Docker is not required. `CHROME_PATH` is optional when Chrome is available at the platform default.

## License

MIT
