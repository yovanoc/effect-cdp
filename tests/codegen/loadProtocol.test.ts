import { expect, it } from "vite-plus/test";
import { decodeProtocol } from "../../scripts/codegen/types.js";

it("defaults omitted domain collections to empty arrays", () => {
  expect(decodeProtocol('{"domains":[{"domain":"Example"}]}')).toEqual({
    domains: [{ domain: "Example", types: [], commands: [], events: [] }],
  });
});

it.each([
  ["domains", { domains: [] }, '["domains"]'],
  ["path traversal", { domains: [{ domain: "../Example" }] }, '["domain"]'],
  ["reserved output", { domains: [{ domain: "Shared" }] }, '["domain"]'],
  [
    "invalid collection",
    { domains: [{ domain: "Example", events: null }] },
    '["events"]',
  ],
  [
    "missing type ID",
    { domains: [{ domain: "Example", types: [{ type: "string" }] }] },
    '["id"]',
  ],
  [
    "missing command name",
    { domains: [{ domain: "Example", commands: [{}] }] },
    '["name"]',
  ],
  [
    "missing parameter type",
    {
      domains: [
        {
          domain: "Example",
          events: [{ name: "changed", parameters: [{ name: "value" }] }],
        },
      ],
    },
    "Expected a type, $ref, or enum",
  ],
  [
    "invalid array items",
    {
      domains: [
        {
          domain: "Example",
          types: [
            {
              id: "Tree",
              type: "object",
              properties: [
                { name: "children", type: "array", items: { $ref: 42 } },
              ],
            },
          ],
        },
      ],
    },
    '["properties"][0]["items"]["$ref"]',
  ],
])("rejects %s instead of silently dropping it", (_, input, path) => {
  expect(() => decodeProtocol(JSON.stringify(input))).toThrow(path);
});
