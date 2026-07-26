import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTypeScript,
  globalIgnores([
    ".next/**",
    ".open-next/**",
    ".wrangler/**",
    "node_modules/**",
    "coverage/**",
    "packages/*/dist/**",
    "playwright-report/**",
    "test-results/**",
    ".taxis/**",
    ".miniwob/**",
    "next-env.d.ts"
  ])
]);
