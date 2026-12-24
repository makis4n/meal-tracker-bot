import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(
            fileURLToPath(new URL("./migrations", import.meta.url)),
          ),
          TELEGRAM_BOT_TOKEN: "test-bot-token",
          TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
          ANTHROPIC_API_KEY: "test-anthropic-key",
          ALLOWED_USER_ID: "4242",
          // Pinned, so the summary tests do not move when the deployed default changes.
          SUMMARY_HOUR: "21",
          WEB_SEARCH: "on",
        },
        // Backstop below the fetch stub in test/setup.ts: nothing leaves the machine.
        outboundService: () => new Response("network is disabled in tests", { status: 599 }),
      },
    })),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
  },
});
