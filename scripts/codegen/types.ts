import { Effect, Schema } from "effect";

const identifier = Schema.String.check(Schema.isPattern(/^[A-Za-z_$][\w$]*$/));
const domainIdentifier = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Za-z0-9_]*$/),
  // These names are already used for generated files or namespaces.
  Schema.makeFilter(
    (name) =>
      !/^(?:index|shared|cdpschema)$/i.test(name) || "Reserved domain name",
  ),
);
const cdpType = Schema.Literals([
  "string",
  "integer",
  "number",
  "boolean",
  "array",
  "object",
  "any",
]).annotate({ identifier: "CDPType" });

const documentation = {
  description: Schema.optionalKey(Schema.String),
  experimental: Schema.optionalKey(Schema.Boolean),
  deprecated: Schema.optionalKey(Schema.Boolean),
};
const bounds = {
  minItems: Schema.optionalKey(Schema.Int),
  maxItems: Schema.optionalKey(Schema.Int),
};
const reference = Schema.Struct({
  type: Schema.optionalKey(cdpType),
  $ref: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?$/),
    ),
  ),
  enum: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
});
const propertyName = Schema.Struct({
  ...documentation,
  ...bounds,
  name: Schema.NonEmptyString,
  optional: Schema.optionalKey(Schema.Boolean),
});

export interface TypeRef extends Schema.Schema.Type<typeof reference> {
  readonly items?: TypeRef;
  readonly properties?: ReadonlyArray<Property>;
}

export interface Property
  extends TypeRef, Schema.Schema.Type<typeof propertyName> {}

const properties = Schema.Array(
  Schema.suspend((): Schema.Codec<Property> => property),
);
const referenceFields = {
  ...reference.fields,
  items: Schema.optionalKey(
    Schema.suspend((): Schema.Codec<TypeRef> => typeRef),
  ),
  properties: Schema.optionalKey(properties),
};
const hasType = Schema.makeFilter(
  (ref: TypeRef) =>
    ref.type !== undefined ||
    ref.$ref !== undefined ||
    ref.enum !== undefined ||
    "Expected a type, $ref, or enum",
);
const typeRef = Schema.Struct(referenceFields)
  .check(hasType)
  .annotate({ identifier: "TypeRef" });
const property = Schema.Struct({ ...referenceFields, ...propertyName.fields })
  .check(hasType)
  .annotate({ identifier: "Property" });
const typeDef = Schema.Struct({
  ...referenceFields,
  ...documentation,
  ...bounds,
  id: identifier,
  type: cdpType,
}).annotate({ identifier: "TypeDef" });
const eventDef = Schema.Struct({
  ...documentation,
  name: identifier,
  parameters: Schema.optionalKey(properties),
}).annotate({ identifier: "EventDef" });
const commandDef = Schema.Struct({
  ...eventDef.fields,
  returns: Schema.optionalKey(properties),
}).annotate({ identifier: "CommandDef" });

const defaultArray = <S extends Schema.Top>(item: S) =>
  Schema.Array(item).pipe(Schema.withDecodingDefaultKey(Effect.succeed([])));

const domain = Schema.Struct({
  ...documentation,
  domain: domainIdentifier,
  dependencies: Schema.optionalKey(Schema.Array(domainIdentifier)),
  types: defaultArray(typeDef),
  commands: defaultArray(commandDef),
  events: defaultArray(eventDef),
}).annotate({ identifier: "Domain" });
const protocol = Schema.Struct({
  domains: Schema.Array(domain).check(Schema.isMinLength(1)),
}).annotate({ identifier: "Protocol" });

export const decodeProtocol = Schema.decodeUnknownSync(
  Schema.fromJsonString(protocol),
);

export type TypeDef = typeof typeDef.Type;
export type EventDef = typeof eventDef.Type;
export type CommandDef = typeof commandDef.Type;
export type Domain = typeof domain.Type;
export type Protocol = typeof protocol.Type;
