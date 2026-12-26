import { strict } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    printWidth: 80,
    ignorePatterns: ["src/generated/**"],
  },
  lint: {
    extends: [strict],
    jsPlugins: ["@enfect/oxlint"],
    options: { typeAware: true, typeCheck: true },
    rules: {
      "effect/avoid-expect-in-if": "error",
      "effect/no-module-mocking": "error",
      "effect/throw-in-effect-gen": "error",
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    overrides: [
      {
        files: ["src/**/*.ts"],
        rules: {
          "effect/avoid-any": "error",
          "effect/avoid-non-null-assertion": "error",
          "effect/avoid-process-env": "error",
          "effect/avoid-ts-ignore": "error",
          "effect/avoid-untagged-errors": "error",
        },
      },
    ],
  },
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts", "tests/**/*.spec.ts"],
          exclude: ["tests/integration.test.ts"],
        },
      },
      {
        test: {
          name: "integration",
          include: ["tests/integration.test.ts"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/generated/**"],
      thresholds: { lines: 80, branches: 80, functions: 80, statements: 80 },
    },
  },
  pack: {
    entry: [
      "src/index.ts",
      "src/generated/*.ts",
      "src/helpers/*.ts",
      "src/layers/*.ts",
    ],
    format: "esm",
    fixedExtension: true,
    sourcemap: true,
    dts: true,
    deps: { neverBundle: true },
  },
});
