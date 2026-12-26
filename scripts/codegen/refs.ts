import type { TypeRef } from "./types.js";

export const domainNamespace = (domain: string): string =>
  domain === "Schema" ? "CdpSchema" : domain;

export const compareText = (a: string, b: string): number =>
  a.localeCompare(b, "en");

export const qualifyRef = (domain: string, ref: string): string =>
  ref.includes(".") ? ref : `${domain}.${ref}`;

export const refDomain = (qualified: string): string =>
  qualified.slice(0, qualified.indexOf("."));

export const refName = (domain: string, qualified: string): string => {
  const targetDomain = refDomain(qualified);
  const name = qualified.slice(targetDomain.length + 1);
  return targetDomain === domain
    ? name
    : `${domainNamespace(targetDomain)}.${name}`;
};

export function* collectRefs(ref: TypeRef): Iterable<string> {
  if (ref.$ref !== undefined) {
    yield ref.$ref;
  } else if (ref.enum === undefined) {
    if (ref.type === "array" && ref.items !== undefined) {
      yield* collectRefs(ref.items);
    } else if (ref.type === "object") {
      for (const property of ref.properties ?? []) {
        yield* collectRefs(property);
      }
    }
  }
}
