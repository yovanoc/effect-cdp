import type { RenderRef } from "../resolveRefs.js";
import type { CommandDef } from "../types.js";
import { emitJSDoc } from "./jsdoc.js";
import { emitMessageStruct, literal } from "./schema.js";

export function emitCommand(
  domain: string,
  cmd: CommandDef,
  renderRef?: RenderRef,
): string {
  const method = `${domain}.${cmd.name}`;
  return [
    emitJSDoc(cmd),
    `export const ${cmd.name} = {`,
    `  method: ${literal(method)} as const,`,
    `  params: ${emitMessageStruct(cmd.parameters, domain, `${method}.params`, renderRef)},`,
    `  result: ${emitMessageStruct(cmd.returns, domain, `${method}.result`, renderRef)},`,
    `} as const`,
  ]
    .filter(Boolean)
    .join("\n");
}
