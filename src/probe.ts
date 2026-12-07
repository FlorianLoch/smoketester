import type { SmokeTest } from "./config";

export type SmokeResult = {
  name: string;
  passed: boolean;
  attempts: number;
  durationMs: number;
  error?: string;
};

async function request(test: SmokeTest, target: URL, signal: AbortSignal, origin?: string): Promise<Response> {
  const url = new URL(target);
  const headers = new Headers(test.requestHeaders);
  if (target.origin !== test.url.origin) {
    headers.delete("authorization");
    headers.delete("cookie");
  }
  const options: BunFetchRequestInit = { method: test.method, redirect: "manual", signal, headers };
  if (origin) {
    url.hostname = origin;
    headers.set("Host", target.host);
    options.tls = { serverName: target.hostname, rejectUnauthorized: true };
    options.proxy = false;
  }
  return fetch(url, options);
}

function httpsTarget(location: string | null, base: URL, hosts: string[]): URL | null {
  const target = location && URL.parse(location, base);
  if (!target || target.protocol !== "https:" || target.username || target.password ||
      !hosts.includes(target.hostname)) return null;
  return target;
}

async function check(test: SmokeTest, origin?: string): Promise<string | undefined> {
  const signal = AbortSignal.timeout(test.timeoutMs);
  try {
    let target = test.url;
    let response = await request(test, target, signal, origin);
    try {
      for (let hop = 0; test.followHttpsRedirects && [301, 302, 303, 307, 308].includes(response.status); hop++) {
        if (hop === 5) return "Exceeded five HTTPS redirects";
        const next = httpsTarget(response.headers.get("location"), target, test.followHttpsRedirects);
        if (!next) return "Redirect left the allowed HTTPS hostnames";
        await response.body?.cancel().catch(() => undefined);
        target = next;
        response = await request(test, target, signal, origin);
      }
      if (!test.statuses.includes(response.status)) {
        return `Expected HTTP ${test.statuses.join(" or ")}, received ${response.status}`;
      }
      if (test.httpsRedirectTo) {
        const next = httpsTarget(response.headers.get("location"), target, test.httpsRedirectTo);
        if (!next) {
          return `Expected an HTTPS redirect to ${test.httpsRedirectTo.join(" or ")}`;
        }
        if (test.httpsRedirectPath && next.pathname !== test.httpsRedirectPath) {
          return `Expected redirect path ${test.httpsRedirectPath}`;
        }
      }
      for (const [name, value] of test.headers) {
        if (response.headers.get(name) !== value) {
          return `Response header ${name} did not match`;
        }
      }
      for (const [name, expected] of test.headersMatch) {
        const value = response.headers.get(name);
        if (value === null || !expected.test(value)) return `Response header ${name} did not match`;
      }
      for (const name of test.secureCookies) {
        const cookie = response.headers.getSetCookie().find(value => value.startsWith(`${name}=`));
        const flags = cookie?.split(";").slice(1).map(flag => flag.trim().toLowerCase());
        if (!flags?.includes("secure") || !flags.includes("httponly")) {
          return `Cookie ${name} must be present, Secure, and HttpOnly`;
        }
      }
      if (test.bodyContains !== undefined || test.bodyMatches) {
        const body = await response.text();
        if (test.bodyContains !== undefined && !body.includes(test.bodyContains)) {
          return "Response body did not contain the expected text";
        }
        if (test.bodyMatches && !test.bodyMatches.test(body)) return "Response body did not match the expected pattern";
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
