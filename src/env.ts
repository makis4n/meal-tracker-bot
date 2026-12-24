/** Worker bindings and vars (generated) plus the secrets set with `wrangler secret put`. */
export type AppEnv = Env & {
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ANTHROPIC_API_KEY: string;
  ALLOWED_USER_ID: string;
};
