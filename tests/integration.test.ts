import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { Effect, Fiber, Schema, Stream } from "effect";
import { expect, it } from "vite-plus/test";

import { Cdp } from "../src/Cdp.js";
import { HttpDiscovery } from "../src/discovery/HttpDiscovery.js";
import * as RuntimeDomain from "../src/generated/Runtime.js";
import * as TargetDomain from "../src/generated/Target.js";
import * as DOM from "../src/helpers/DOM.js";
import * as Form from "../src/helpers/Form.js";
import * as Page from "../src/helpers/Page.js";
import * as Runtime from "../src/helpers/Runtime.js";
import * as Target from "../src/helpers/Target.js";
import { TargetId } from "../src/types.js";
import { launchChrome } from "./Chrome.js";

const pageUrl = `data:text/html,${encodeURIComponent(
  `<title>ready</title>
   <button id="button" onclick="document.title='clicked'; console.log('button clicked')">Click</button>
   <form onsubmit="event.preventDefault(); document.getElementById('submitted').textContent = this.elements.entry.value">
     <input id="field" name="entry" onkeydown="if (event.key === 'Enter') { event.preventDefault(); this.form.requestSubmit() }">
   </form>
   <output id="submitted"></output>`,
)}`;

it("discovers and drives a real Chrome tab through the Node CDP layer", async () => {
  const chrome = await launchChrome();
  const config = {
    webSocketDebuggerUrl: chrome.webSocketDebuggerUrl,
    eventBufferSize: 64,
  };
  try {
    await Effect.gen(function* () {
      const discovery = yield* HttpDiscovery;
      const version = yield* discovery.version;
      expect(version.Browser).toMatch(/Chrome\//);
      expect(version.webSocketDebuggerUrl).toBe(config.webSocketDebuggerUrl);

      const tab = yield* discovery.newTab("about:blank");
      const targets = yield* discovery.list;
      expect(targets).toContainEqual(
        expect.objectContaining({ id: tab.id, type: "page" }),
      );

      yield* Effect.gen(function* () {
        const cdp = yield* Cdp;
        const { targetInfos } = yield* cdp.root.send(
          TargetDomain.getTargets,
          {},
        );
        expect(targetInfos).toContainEqual(
          expect.objectContaining({ targetId: tab.id, type: "page" }),
        );

        const sessionId = yield* Target.attach(cdp, tab.id);
        const session = cdp.session(sessionId);
        yield* Page.goto(cdp, sessionId, pageUrl);
        expect(
          yield* Runtime.evaluate(
            cdp,
            sessionId,
            "document.title",
            Schema.String,
          ),
        ).toBe("ready");

        const node = yield* DOM.querySelector(cdp, sessionId, "#button");
        yield* session.send(RuntimeDomain.enable, {});
        const clickEvent = yield* session.events.pipe(
          Stream.filter(
            (event) => event.method === RuntimeDomain.consoleAPICalled.method,
          ),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* DOM.click(cdp, sessionId, node);
        expect(yield* Fiber.join(clickEvent)).toMatchObject({
          _tag: "Some",
          value: { sessionId, params: { args: [{ value: "button clicked" }] } },
        });
        expect(
          yield* Runtime.evaluate(
            cdp,
            sessionId,
            "document.title",
            Schema.String,
          ),
        ).toBe("clicked");

        const field = yield* DOM.querySelector(cdp, sessionId, "#field");
        const literal = "path\\folder `tick` ${literal}";
        yield* Form.fill(cdp, sessionId, field, literal);
        yield* Form.type(cdp, sessionId, " +?!");
        yield* Form.press(cdp, sessionId, "Enter");
        expect(
          yield* Runtime.evaluate(
            cdp,
            sessionId,
            "document.getElementById('submitted').textContent",
            Schema.String,
          ),
        ).toBe(`${literal} +?!`);

        yield* cdp.root.send(TargetDomain.setDiscoverTargets, {
          discover: true,
        });
        const isOurTab = Schema.is(
          Schema.Struct({ targetId: Schema.Literal(tab.id) }),
        );
        const closed = yield* cdp.root.events.pipe(
          Stream.filter(
            (event) =>
              event.method === TargetDomain.targetDestroyed.method &&
              isOurTab(event.params),
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* discovery.close(TargetId.makeUnsafe(tab.id));
        yield* Fiber.join(closed);
        expect(
          (yield* discovery.list).map((target) => target.id),
        ).not.toContain(tab.id);
      }).pipe(Effect.provide(Cdp.layerNode(config)));
    }).pipe(
      Effect.provide(HttpDiscovery.layer(config)),
      Effect.timeout("15 seconds"),
      Effect.runPromise,
    );
  } finally {
    await chrome.close();
  }
}, 35_000);

it("waits for the replacement document to load after a client-side redirect", async () => {
  let original: ServerResponse | undefined;
  await using fixture = createServer((request, response) => {
    switch (request.url) {
      case "/":
        original = response;
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.write('<!doctype html><img src="/pending">');
        break;
      case "/pending":
        // Leave the image pending and only then let the original document redirect.
        original?.end('<script>location.replace("/destination")</script>');
        break;
      case "/destination":
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(
          '<script>onload = () => { document.title = "redirected" }</script>',
        );
        break;
      default:
        response.writeHead(404).end();
    }
  }).listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const address = fixture.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a loopback TCP fixture");
  }
  const url = `http://127.0.0.1:${address.port}/`;
  const chrome = await launchChrome();
  const config = {
    webSocketDebuggerUrl: chrome.webSocketDebuggerUrl,
    eventBufferSize: 64,
  };
  try {
    await Effect.gen(function* () {
      const discovery = yield* HttpDiscovery;
      const tab = yield* discovery.newTab("about:blank");
      const cdp = yield* Cdp;
      const sessionId = yield* Target.attach(cdp, tab.id);
      yield* Page.goto(cdp, sessionId, url).pipe(Effect.timeout("5 seconds"));
      expect(
        yield* Runtime.evaluate(
          cdp,
          sessionId,
          "document.title",
          Schema.String,
        ),
      ).toBe("redirected");
    }).pipe(
      Effect.provide([HttpDiscovery.layer(config), Cdp.layerNode(config)]),
      Effect.timeout("15 seconds"),
      Effect.runPromise,
    );
  } finally {
    fixture.closeAllConnections();
    await chrome.close();
  }
}, 35_000);
