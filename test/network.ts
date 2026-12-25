import { vi } from "vitest";

export const unexpectedFetches: string[] = [];

export interface FetchCall {
  url: string;
  /** The parsed JSON, or the form of an upload. */
  body: unknown;
  /** Only for an upload: the headers set besides the ones fetch adds. */
  uploadHeaders?: HeadersInit | null;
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
    const body = init?.body;
    calls.push({
      url,
      body: typeof body === "string" ? JSON.parse(body) : body instanceof FormData ? body : undefined,
      ...(body instanceof FormData ? { uploadHeaders: init?.headers ?? null } : {}),
    });
    return response;
  });
  return calls;
}
