import { compareText } from "./refs.js";
import type { Domain, Protocol } from "./types.js";

const sortDomain = (domain: Domain): Domain => ({
  ...domain,
  types: domain.types.toSorted((left, right) => compareText(left.id, right.id)),
  commands: domain.commands.toSorted((left, right) =>
    compareText(left.name, right.name),
  ),
  events: domain.events.toSorted((left, right) =>
    compareText(left.name, right.name),
  ),
});

export function sortProtocol(protocol: Protocol): Protocol {
  return {
    domains: protocol.domains
      .map(sortDomain)
      .sort((left, right) => compareText(left.domain, right.domain)),
  };
}
