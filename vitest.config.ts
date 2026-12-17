import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export const TEST_SECRETS = {
  ENVIRONMENT: "test",
  PUBLIC_BASE_URL: "https://fw.test",
  TELEPHONY_MODE: "sim",
  DEMO_MODE: "true",
  LLM_MODE: "off",
  RETRY_DELAY_SECONDS: "60",
  MAX_ACTIVE_PERMITS: "50",
  MAX_CALLS_PER_DAY: "500",
  ADMIN_TOKEN: "test-admin-token-0123456789abcdef",
  WS_TOKEN_SECRET: "test-ws-secret-0123456789abcdef",
  TWILIO_ACCOUNT_SID: "ACtest0000000000000000000000000000",
  TWILIO_AUTH_TOKEN: "test-auth-token-0123456789abcdef",
  TWILIO_API_KEY_SID: "SKtest",
  TWILIO_API_KEY_SECRET: "test-key-secret",
  TWILIO_FROM_NUMBER: "+15005550006",
};

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    test: {
      projects: [
        {
          test: {
            name: "unit",
            include: ["test/unit/**/*.test.ts"],
            environment: "node",
          },
        },
        {
          plugins: [
            cloudflareTest({
              wrangler: { configPath: "./wrangler.jsonc" },
              miniflare: {
                bindings: { ...TEST_SECRETS, TEST_MIGRATIONS: migrations },
              },
            }),
          ],
          test: {
            name: "integration",
            include: ["test/integration/**/*.test.ts"],
            setupFiles: ["./test/integration/setup.ts"],
          },
        },
      ],
    },
  };
});
