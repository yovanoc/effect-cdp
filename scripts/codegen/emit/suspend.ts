import { recursiveTypeName, type ResolvedDomain } from "../resolveRefs.js";
import type { Property, TypeDef, TypeRef } from "../types.js";
import { annotate, emitTypeRef, literal } from "./schema.js";

const jsonType = "Schema.Schema.Type<typeof Schema.Json>";

const emitTsType = (ref: TypeRef, resolved: ResolvedDomain): string => {
  if (ref.$ref !== undefined) return resolved.renderTypeRef(ref.$ref);
  if (ref.enum !== undefined) return ref.enum.map(literal).join(" | ");
  switch (ref.type) {
    case "array":
      return `ReadonlyArray<${ref.items === undefined ? jsonType : emitTsType(ref.items, resolved)}>`;
    case "object":
      return ref.properties?.length
        ? emitFields(ref.properties, resolved)
        : jsonType;
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return jsonType;
  }
};

const emitFields = (
  properties: ReadonlyArray<Property>,
  resolved: ResolvedDomain,
): string =>
  `{\n${properties
    .map((property) => {
      const value = emitTsType(property, resolved);
      return `  readonly ${literal(property.name)}${property.optional === true ? `?: ${value} | undefined` : `: ${value}`};`;
    })
    .join("\n")}\n}`;

export function emitRecursiveType(
  type: TypeDef,
  resolved: ResolvedDomain,
): string {
  const domain = resolved.domain.domain;
  const name = recursiveTypeName(domain, type.id);
  const body = emitTsType(type, resolved);
  const declaration =
    type.type === "object" && type.properties?.length
      ? `export interface ${name} ${body}`
      : `export type ${name} = ${body};`;
  const schema = emitTypeRef(type, domain, resolved.renderSchemaRef);
  return `${declaration}\nexport const ${type.id}: Schema.Codec<${name}> = ${annotate(`Schema.suspend(() => ${schema})`, `${domain}.${type.id}`)};`;
}
