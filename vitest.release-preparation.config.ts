import { defineConfig, mergeConfig } from "vitest/config";
import original from "./vitest.config";
export default mergeConfig(original,defineConfig({esbuild:{jsx:"automatic"},test:{include:["server/**/*.test.ts","server/**/*.spec.ts","client/src/**/*.test.ts","client/src/**/*.spec.ts","client/src/**/*.test.tsx","client/src/**/*.spec.tsx","shared/**/*.test.ts","shared/**/*.spec.ts"],environmentMatchGlobs:[["client/src/**/*.test.tsx","happy-dom"],["client/src/**/*.spec.tsx","happy-dom"]],maxWorkers:2,minWorkers:1,testTimeout:15000}}));
