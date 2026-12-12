import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, ".") } },
  test: {
    environment: "node",
    include: [
      "tests/integration/clinical-scheduling-tenant.integration.ts",
      "tests/integration/payment-allocation-tenant.integration.ts",
      "tests/integration/payment-charge-tenant.integration.ts",
      "tests/integration/insurance-claims-tenant.integration.ts",
      "tests/integration/admin-bootstrap-concurrency.integration.ts",
    ],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
