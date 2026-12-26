import type { RenderRef } from "../resolveRefs.js";
import type { EventDef } from "../types.js";
import { emitJSDoc } from "./jsdoc.js";
import { emitMessageStruct, literal } from "./schema.js";

export function emitEvent(
  domain: string,
  event: EventDef,
  renderRef?: RenderRef,
): string {
  const method = `${domain}.${event.name}`;
  return [
    emitJSDoc(event),
    `export const ${event.name} = {`,
    `  method: ${literal(method)} as const,`,
    `  params: ${emitMessageStruct(event.parameters, domain, `${method}.params`, renderRef)},`,
    `} as const`,
  ]
    .filter(Boolean)
    .join("\n");
}
