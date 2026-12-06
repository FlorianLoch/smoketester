import type { SmokeTest } from "./config";

export type SmokeResult = {
  name: string;
  passed: boolean;
  attempts: number;
  durationMs: number;
  error?: string;
};

async function check(test: SmokeTest): Promise<string | undefined> {
  const signal = AbortSignal.timeout(test.timeoutMs);
  try {
    const response = await fetch(test.url, { method: test.method, redirect: "manual", signal });
    try {
      if (response.status !== test.status) {
        return `Expected HTTP ${test.status}, received ${response.status}`;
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

export async function runSmokeTest(test: SmokeTest): Promise<SmokeResult> {
  const started = performance.now();
  let attempts = 1;
  let error = await check(test);
  while (error !== undefined && attempts < test.attempts) {
    await Bun.sleep(test.retryDelayMs);
    attempts += 1;
    error = await check(test);
  }

  return {
    name: test.name,
    passed: error === undefined,
    attempts,
    durationMs: Math.round(performance.now() - started),
    error,
  };
}
