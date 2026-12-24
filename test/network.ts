import { vi } from "vitest";

export const unexpectedFetches: string[] = [];

export interface FetchCall {
  url: string;
  body: unknown;
}

/**
 * Answer outbound fetches from `route`. A URL it returns undefined for fails the test.
 */
export function stubFetch(route: (url: string) => Response | undefined): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const response = route(url);
    if (!response) {
      unexpectedFetches.push(url);
      throw new Error(`Unexpected fetch in test: ${url}`);
    }
    calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    return response;
  });
  return calls;
}
