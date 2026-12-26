import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  decodeProtocol,
  type Protocol,
} from "../../../scripts/codegen/types.js";

export function loadFixture(name: string): Protocol {
  const raw = readFileSync(join(import.meta.dirname, `${name}.json`), "utf-8");
  return decodeProtocol(raw);
}
