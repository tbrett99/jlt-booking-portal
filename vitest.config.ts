import { defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);

export default defineConfig({
  root: templateRoot,
  esbuild: { jsx: "automatic" },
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
      "client/src/pages/admin/AdminCommissions.agent-ready-filters.test.tsx",
      "client/src/pages/admin/AdminCommissions.agent-ready-actions.test.tsx",
      "client/src/pages/admin/CommissionDue.full-width-layout.test.tsx",
      "client/src/pages/admin/commissions.annotations.test.tsx",
      "client/src/pages/agent/commissions.layout.test.tsx",
      "client/src/components/AgentReadyActionsDialog.test.tsx",
      "shared/academy-assessment-drafts.test.ts",
      "client/src/components/academy-campaigns/**/*.test.tsx",
      "client/src/components/academy-actions/**/*.test.tsx",
      "client/src/pages/admin/AdminAcademyCampaigns*.test.tsx",
      "client/src/pages/academy/AcademyCampaigns*.test.tsx",
      "client/src/pages/agent/OnboardingDashboard.direct-debit.test.tsx",
      "client/src/pages/**/AgentCrm.direct-debit.test.tsx",
      "client/src/components/signed-agreements/TestSigningDialog.test.tsx",
    ],
    environmentMatchGlobs: [
      [
        "client/src/pages/academy/AcademyCourse.draft-dom.test.tsx",
        "happy-dom",
      ],
      ["client/src/components/AcademyDraftSupport.test.tsx", "happy-dom"],
      ["client/src/pages/admin/AdminAgentEngagement.one-to-one.test.tsx", "happy-dom"],
      ["client/src/components/academy-campaigns/**/*.test.tsx", "happy-dom"],
      ["client/src/components/academy-actions/**/*.test.tsx", "happy-dom"],
      ["client/src/pages/admin/AdminAcademyCampaigns*.test.tsx", "happy-dom"],
      ["client/src/pages/academy/AcademyCampaigns*.test.tsx", "happy-dom"],
      ["client/src/pages/agent/OnboardingDashboard.direct-debit.test.tsx", "happy-dom"],
      ["client/src/pages/**/AgentCrm.direct-debit.test.tsx", "happy-dom"],
    ],
  },
});
