import type { SmokeTest } from "./config";

export type SmokeResult = {
  name: string;
  passed: boolean;
  attempts: number;
  durationMs: number;
  error?: string;
};

async function check(test: SmokeTest, origin?: string): Promise<string | undefined> {
  const signal = AbortSignal.timeout(test.timeoutMs);
  const url = new URL(test.url);
  const options: BunFetchRequestInit = { method: test.method, redirect: "manual", signal };
  if (origin) {
    url.hostname = origin;
    options.headers = { Host: test.url.host };
    options.tls = { serverName: test.url.hostname, rejectUnauthorized: true };
    options.proxy = false;
  }
  try {
    const response = await fetch(url, options);
    try {
      if (!test.statuses.includes(response.status)) {
        return `Expected HTTP ${test.statuses.join(" or ")}, received ${response.status}`;
      }
      if (test.httpsRedirectTo) {
        const location = response.headers.get("location");
        const target = location && URL.parse(location, test.url);
        if (!target || target.protocol !== "https:" || target.username || target.password ||
            !test.httpsRedirectTo.includes(target.hostname)) {
          return `Expected an HTTPS redirect to ${test.httpsRedirectTo.join(" or ")}`;
        }
      }
      for (const [name, value] of test.headers) {
        if (response.headers.get(name) !== value) {
          return `Response header ${name} did not match`;
        }
      }
      if (test.bodyContains !== undefined && !(await response.text()).includes(test.bodyContains)) {
        return "Response body did not contain the expected text";
      }
    } finally {
      if (!response.bodyUsed) {
        await response.body?.cancel().catch(() => undefined);
      }
    }
  } catch (error) {
    if (signal.aborted) {
      return `Request timed out after ${test.timeoutMs} ms`;
    }
    return error instanceof Error ? error.message : "Request failed";
  }
}

export async function runSmokeTest(test: SmokeTest, origin?: string): Promise<SmokeResult> {
  const started = performance.now();
  let attempts = 1;
  let error = await check(test, origin);
  while (error !== undefined && attempts < test.attempts) {
    await Bun.sleep(test.retryDelayMs);
    attempts += 1;
    error = await check(test, origin);
  }

  return {
    name: test.name,
    passed: error === undefined,
    attempts,
    durationMs: Math.round(performance.now() - started),
    error,
  };
}
