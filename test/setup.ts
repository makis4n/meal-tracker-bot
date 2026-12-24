import { applyD1Migrations, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, vi } from "vitest";
import { unexpectedFetches } from "./network";

// Every test starts from an empty, migrated database and a fetch that refuses everything.
beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  unexpectedFetches.length = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    unexpectedFetches.push(url);
    throw new Error(`Unexpected fetch in test: ${url}`);
  });
});

// The code under test swallows some errors, so the failure has to be raised here.
afterEach(() => {
  vi.restoreAllMocks();
  if (unexpectedFetches.length > 0) {
    throw new Error(`Unexpected fetch in test: ${unexpectedFetches.join(", ")}`);
  }
});
