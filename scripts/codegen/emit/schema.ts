import { qualifyRef, refName } from "../refs.js";
import type { RenderRef } from "../resolveRefs.js";
import type { Property, TypeDef, TypeRef } from "../types.js";
import { emitJSDoc } from "./jsdoc.js";

const primitiveSchemas = {
  string: "Schema.String",
  integer: "Schema.Int",
  number: "Schema.Finite",
  boolean: "Schema.Boolean",
  any: "Schema.Json",
};

export const literal = (value: string): string => JSON.stringify(value);

export const annotate = (expression: string, identifier: string): string =>
  `${expression}.annotate({ identifier: ${literal(identifier)} })`;

const emitStruct = (
  properties: ReadonlyArray<Property> | undefined,
  domain: string,
  renderRef: RenderRef | undefined,
  documented: boolean,
): string => {
  const fields = (properties ?? []).map((property) => {
    const schema = emitTypeRef(property, domain, renderRef);
    const field = `${literal(property.name)}: ${property.optional === true ? `Schema.optional(${schema})` : schema}`;
    const jsdoc = documented ? emitJSDoc(property) : "";
    return jsdoc === "" ? field : `${jsdoc}\n${field}`;
  });
  return fields.length === 0
    ? "Schema.Struct({})"
    : `Schema.Struct({\n${fields.join(",\n").replace(/^/gm, documented ? "    " : "  ")}\n})`;
};

export function emitTypeRef(
  ref: TypeRef,
  domain: string,
  renderRef?: RenderRef,
): string {
  if (ref.$ref !== undefined) {
    return (
      renderRef?.(ref.$ref) ?? refName(domain, qualifyRef(domain, ref.$ref))
    );
  }
  if (ref.enum !== undefined) {
    return `Schema.Literals([${ref.enum.map(literal).join(", ")}])`;
  }
  if (ref.type === "array") {
    const item =
      ref.items === undefined
        ? "Schema.Json"
        : emitTypeRef(ref.items, domain, renderRef);
    return `Schema.Array(${item})`;
  }
  if (ref.type === "object") {
    return ref.properties?.length
      ? emitStruct(ref.properties, domain, renderRef, false)
      : "Schema.Json";
  }
  return ref.type === undefined ? "Schema.Json" : primitiveSchemas[ref.type];
}

export function emitTypeDef(
  type: TypeDef,
  domain: string,
  renderRef?: RenderRef,
): string {
  return `export const ${type.id} = ${annotate(emitTypeRef(type, domain, renderRef), `${domain}.${type.id}`)};`;
}

export const emitMessageStruct = (
  properties: ReadonlyArray<Property> | undefined,
  domain: string,
  identifier: string,
  renderRef?: RenderRef,
): string =>
  annotate(emitStruct(properties, domain, renderRef, true), identifier);
