import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { decodeProtocol, type Protocol } from "./types.js";

const resolve = createRequire(import.meta.url).resolve;

const readProtocolFile = (fileName: string): Protocol =>
  decodeProtocol(
    readFileSync(resolve(`devtools-protocol/json/${fileName}`), "utf-8"),
  );

export function loadProtocol(): Protocol {
  const js = readProtocolFile("js_protocol.json");
  const browser = readProtocolFile("browser_protocol.json");
  const domains = new Map(
    [...js.domains, ...browser.domains].map((domain) => [
      domain.domain,
      domain,
    ]),
  );
  return { domains: [...domains.values()] };
}
