import {
  collectRefs,
  compareText,
  qualifyRef,
  refDomain,
  refName,
} from "./refs.js";
import { tarjanSCC } from "./scc.js";
import type { Domain, Protocol, TypeDef, TypeRef } from "./types.js";

export type RenderRef = (ref: string) => string;

export interface ResolvedDomain {
  readonly domain: Domain;
  readonly imports: ReadonlyArray<string>;
  readonly types: ReadonlyArray<TypeDef>;
  readonly isRecursive: (id: string) => boolean;
  readonly renderSchemaRef: RenderRef;
  readonly renderTypeRef: RenderRef;
}

export const recursiveTypeName = (domain: string, id: string): string =>
  `${domain}${id}Type`;

export function resolveRefs(protocol: Protocol): ReadonlyArray<ResolvedDomain> {
  const types = new Map(
    protocol.domains.flatMap((domain) =>
      domain.types.map(
        (type) => [qualifyRef(domain.domain, type.id), type] as const,
      ),
    ),
  );
  const refs = (domain: string, fields: Iterable<TypeRef>): Array<string> => {
    const targets = new Set<string>();
    for (const field of fields) {
      for (const ref of collectRefs(field)) {
        const target = qualifyRef(domain, ref);
        if (!types.has(target)) {
          throw new Error(`Unknown protocol reference ${target} in ${domain}`);
        }
        targets.add(target);
      }
    }
    return [...targets].sort(compareText);
  };
  const typeDeps = new Map(
    [...types].map(([id, type]) => [id, refs(refDomain(id), [type])]),
  );
  const edges = (id: string): ReadonlyArray<string> => typeDeps.get(id) ?? [];
  const recursive = new Set(
    tarjanSCC([...types.keys()], edges)
      .filter(
        (component) =>
          component.length > 1 ||
          component.some((id) => edges(id).includes(id)),
      )
      .flat(),
  );

  const imports = new Map(
    protocol.domains.map(({ domain, types, commands, events }) => {
      const targets = [
        ...types.flatMap((type) => edges(qualifyRef(domain, type.id))),
        ...refs(
          domain,
          commands.flatMap((command) => [
            ...(command.parameters ?? []),
            ...(command.returns ?? []),
          ]),
        ),
        ...refs(
          domain,
          events.flatMap((event) => event.parameters ?? []),
        ),
      ];
      return [
        domain,
        [...new Set(targets.map(refDomain))]
          .filter((target) => target !== domain)
          .sort(compareText),
      ];
    }),
  );
  const groups = new Map<string, ReadonlyArray<string>>();
  for (const group of tarjanSCC(
    [...imports.keys()],
    (id) => imports.get(id) ?? [],
  )) {
    for (const domain of group) {
      groups.set(domain, group);
    }
  }

  return protocol.domains.map((domain) => {
    const name = domain.domain;
    const ordered: Array<TypeDef> = [];
    const visited = new Set<string>();
    const visit = (id: string): void => {
      if (visited.has(id)) return;
      visited.add(id);
      const type = types.get(id);
      if (type === undefined) return;
      // A suspended declaration doesn't evaluate any of its dependencies yet.
      if (!recursive.has(id)) {
        for (const target of edges(id)) {
          if (refDomain(target) === name) visit(target);
        }
      }
      ordered.push(type);
    };
    for (const type of domain.types) visit(qualifyRef(name, type.id));

    return {
      domain,
      imports: imports.get(name) ?? [],
      types: ordered,
      isRecursive: (id) => recursive.has(qualifyRef(name, id)),
      renderSchemaRef: (ref) => {
        const id = qualifyRef(name, ref);
        const target = refDomain(id);
        const value = refName(name, id);
        // Module cycles may also come from commands and events, not just recursive types.
        return target !== name && groups.get(name) === groups.get(target)
          ? `Schema.suspend(() => ${value})`
          : value;
      },
      renderTypeRef: (ref) => {
        const id = qualifyRef(name, ref);
        const target = refDomain(id);
        return recursive.has(id)
          ? refName(
              name,
              qualifyRef(
                target,
                recursiveTypeName(target, refName(target, id)),
              ),
            )
          : `Schema.Schema.Type<typeof ${refName(name, id)}>`;
      },
    };
  });
}
