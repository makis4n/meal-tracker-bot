// Bindings that only exist under test, on top of the generated Env.
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    TELEGRAM_BOT_TOKEN: string;
    TELEGRAM_WEBHOOK_SECRET: string;
    ANTHROPIC_API_KEY: string;
    ALLOWED_USER_ID: string;
    ACCESS_PASSWORD?: string;
  }
}
