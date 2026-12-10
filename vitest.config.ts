import { defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);

export default defineConfig({
  root: templateRoot,
  resolve: {
    alias: {
      "@": path.resolve(templateRoot, "client", "src"),
      "@shared": path.resolve(templateRoot, "shared"),
      "@assets": path.resolve(templateRoot, "attached_assets"),
    },
  },
  test: {
    environment: "node",
    include: [
      "server/**/*.test.ts",
      "server/**/*.spec.ts",
      "client/src/**/*.test.ts",
      "client/src/**/*.spec.ts",
      "client/src/pages/academy/AcademyCourse.draft-dom.test.tsx",
      "client/src/components/AcademyDraftSupport.test.tsx",
      "client/src/pages/admin/AdminAgentEngagement.one-to-one.test.tsx",
      "shared/academy-assessment-drafts.test.ts",
    ],
    environmentMatchGlobs: [
      [
        "client/src/pages/academy/AcademyCourse.draft-dom.test.tsx",
        "happy-dom",
      ],
      ["client/src/components/AcademyDraftSupport.test.tsx", "happy-dom"],
      ["client/src/pages/admin/AdminAgentEngagement.one-to-one.test.tsx", "happy-dom"],
    ],
  },
});
