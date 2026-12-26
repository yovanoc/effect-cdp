import { describe, expect, it } from "vite-plus/test";
import { renderProtocol } from "../../scripts/codegen.js";
import { loadFixture } from "./fixtures/loader.js";

describe("protocol generation", () => {
  it("orders qualified local refs before use without suspending them", () => {
    const files = renderProtocol(loadFixture("simple"));
    const domain = files.get("Simple.ts") ?? "";
    expect(domain).toMatch(
      /export const Status = [\s\S]+export const Payload = /,
    );
    expect(domain).toContain('"status": Status');
    expect(domain).not.toContain("Schema.suspend");
  });

  it("retains a typed schema for a recursive array property", () => {
    const domain = renderProtocol(loadFixture("recursive")).get("Tree.ts");
    expect(domain).toContain(
      'readonly "children"?: ReadonlyArray<TreeNodeType> | undefined',
    );
    expect(domain).toContain(
      "export const Node: Schema.Codec<TreeNodeType> = Schema.suspend",
    );
    expect(domain).toContain("Schema.optional(Schema.Array(Node))");
  });

  it("keeps cross-domain recursive declarations in their public domains", () => {
    const protocol = loadFixture("crossDomain");
    const files = renderProtocol(protocol);
    expect(files.get("A.ts")).toContain('import * as B from "./B.js"');
    expect(files.get("A.ts")).toContain('readonly "y"?: B.BYType | undefined');
    expect(files.get("A.ts")).toContain("Schema.suspend(() => B.Y)");
    expect(files.get("B.ts")).toContain(
      "export const Y: Schema.Codec<BYType> = Schema.suspend",
    );
    expect(files.get("B.ts")).toContain("Schema.suspend(() => A.X)");
    expect(files.get("Shared.ts")).not.toContain("export const");
    expect([
      ...renderProtocol({ domains: [...protocol.domains].reverse() }),
    ]).toEqual([...files]);
  });

  it("suspends message refs within an import cycle, not edges to a separate cycle", () => {
    const files = renderProtocol({
      domains: [
        {
          domain: "A",
          types: [{ id: "Value", type: "string" }],
          commands: [
            {
              name: "command",
              returns: [
                { name: "b", $ref: "B.Value" },
                { name: "c", $ref: "C.Value" },
              ],
            },
          ],
          events: [],
        },
        {
          domain: "B",
          types: [{ id: "Value", type: "integer" }],
          commands: [],
          events: [
            { name: "event", parameters: [{ name: "a", $ref: "A.Value" }] },
          ],
        },
        {
          domain: "C",
          types: [{ id: "Value", type: "string" }],
          commands: [
            { name: "command", parameters: [{ name: "d", $ref: "D.Value" }] },
          ],
          events: [],
        },
        {
          domain: "D",
          types: [{ id: "Value", type: "string" }],
          commands: [
            { name: "command", parameters: [{ name: "c", $ref: "C.Value" }] },
          ],
          events: [],
        },
      ],
    });
    expect(files.get("A.ts")).toContain('"b": Schema.suspend(() => B.Value)');
    expect(files.get("B.ts")).toContain('"a": Schema.suspend(() => A.Value)');
    expect(files.get("A.ts")).toContain('"c": C.Value');
  });
});
