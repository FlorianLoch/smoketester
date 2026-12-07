type Timing = {
  attempts: number;
  timeoutMs: number;
  retryDelayMs: number;
};

export type SmokeTest = Timing & {
  name: string;
  url: URL;
  method: "GET" | "HEAD";
  statuses: readonly number[];
  headers: Headers;
  headersMatch: Map<string, RegExp>;
  requestHeaders: Headers;
  secureCookies: string[];
  bodyContains?: string;
  bodyMatches?: RegExp;
  httpsRedirectTo?: string[];
  httpsRedirectPath?: string;
  followHttpsRedirects?: string[];
};

const timingFields = ["attempts", "timeoutMs", "retryDelayMs"];
const defaultTiming: Timing = { attempts: 1, timeoutMs: 5_000, retryDelayMs: 1_000 };
const redirectStatuses = [301, 302, 303, 307, 308];

function mapping(value: unknown, path: string, fields?: string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be a mapping`);
  }

  if (fields) {
    const unknownField = Object.keys(value).find((key) => !fields.includes(key));
    if (unknownField) {
      throw new Error(`${path} has an unknown field: ${unknownField}`);
    }
  }

  return value as Record<string, unknown>;
}

function integer(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${path} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${path} must be a non-empty string`);
  }
  return value;
}

function timing(values: Record<string, unknown>, path: string, defaults: Timing): Timing {
  return {
    attempts: integer(values.attempts ?? defaults.attempts, `${path}.attempts`, 1, Number.MAX_SAFE_INTEGER),
    timeoutMs: integer(values.timeoutMs ?? defaults.timeoutMs, `${path}.timeoutMs`, 1, 2_147_483_647),
    retryDelayMs: integer(values.retryDelayMs ?? defaults.retryDelayMs, `${path}.retryDelayMs`, 0, 2_147_483_647),
  };
}

function httpUrl(value: string, path: string, baseUrl?: URL): URL {
  let url: URL;
  try {
    url = new URL(value, baseUrl);
  } catch {
    throw new Error(`${path} must be an HTTP(S) URL or a path resolved with --base-url`);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${path} must use HTTP or HTTPS without URL credentials`);
  }
  return url;
}

function redirectHosts(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${path} must be a non-empty list of hostnames`);
  }
  return value.map((entry, index) => {
    const field = `${path}[${index}]`;
    const hostname = text(entry, field).toLowerCase();
    if (httpUrl(`https://${hostname}`, field).hostname !== hostname) {
      throw new Error(`${field} must be a hostname without a port or path`);
    }
    return hostname;
  });
}

function pattern(value: unknown, path: string): RegExp {
  try {
    return new RegExp(text(value, path), "is");
  } catch (error) {
    throw new Error(`${path} is not a valid regular expression`, { cause: error });
  }
}

function headerValues(values: unknown, path: string): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(mapping(values ?? {}, path))) {
    headers.set(name, text(value, `${path}.${name}`));
  }
  return headers;
}

export function parseConfig(source: string, base?: string): SmokeTest[] {
  const config = mapping(Bun.YAML.parse(source), "configuration", ["defaults", "tests"]);
  const baseUrl = base === undefined ? undefined : httpUrl(base, "--base-url");
  const defaults = timing(mapping(config.defaults ?? {}, "defaults", timingFields), "defaults", defaultTiming);
  if (!Array.isArray(config.tests) || config.tests.length === 0) {
    throw new Error("tests must be a non-empty list");
  }

  return config.tests.map((value, index) => {
    const path = `tests[${index}]`;
    const test = mapping(value, path, ["name", "url", "method", "expect", "requestHeaders", "followHttpsRedirects", ...timingFields]);
    const expect = mapping(test.expect ?? {}, `${path}.expect`, [
      "status", "headers", "headersMatch", "bodyContains", "bodyMatches", "secureCookies",
      "httpsRedirectTo", "httpsRedirectPath",
    ]);
    const method = test.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      throw new Error(`${path}.method must be GET or HEAD`);
    }
    if (method === "HEAD" && (expect.bodyContains !== undefined || expect.bodyMatches !== undefined)) {
      throw new Error(`${path} body expectations require GET`);
    }

    const httpsRedirectTo = expect.httpsRedirectTo === undefined
      ? undefined
      : redirectHosts(expect.httpsRedirectTo, `${path}.expect.httpsRedirectTo`);
    const httpsRedirectPath = expect.httpsRedirectPath === undefined
      ? undefined
      : text(expect.httpsRedirectPath, `${path}.expect.httpsRedirectPath`);
    if (httpsRedirectPath && (!httpsRedirectTo || !httpsRedirectPath.startsWith("/"))) {
      throw new Error(`${path}.expect.httpsRedirectPath requires httpsRedirectTo and a path starting with /`);
    }
    const followHttpsRedirects = test.followHttpsRedirects === undefined
      ? undefined
      : redirectHosts(test.followHttpsRedirects, `${path}.followHttpsRedirects`);
    if (followHttpsRedirects && httpsRedirectTo) {
      throw new Error(`${path} must choose between following and checking the redirect response`);
    }
    const defaultStatuses = httpsRedirectTo ? redirectStatuses : [200];
    const statusValues = Array.isArray(expect.status) ? expect.status : [expect.status];
    const statuses = expect.status == null ? defaultStatuses : statusValues.map((status, index) =>
      integer(status, `${path}.expect.status[${index}]`, 200, 599)
    );
    if (statuses.length === 0) throw new Error(`${path}.expect.status must include at least one status`);
    if (httpsRedirectTo && !statuses.every(status => redirectStatuses.includes(status))) {
      throw new Error(`${path}.expect.status must be a redirect status when httpsRedirectTo is set`);
    }

    const secureCookies = expect.secureCookies ?? [];
    if (!Array.isArray(secureCookies)) throw new Error(`${path}.expect.secureCookies must be a list`);
    const headerPatterns = Object.entries(mapping(expect.headersMatch ?? {}, `${path}.expect.headersMatch`));
    return {
      ...timing(test, path, defaults),
      name: text(test.name, `${path}.name`),
      url: httpUrl(text(test.url, `${path}.url`), `${path}.url`, baseUrl),
      method,
      statuses,
      headers: headerValues(expect.headers, `${path}.expect.headers`),
      requestHeaders: headerValues(test.requestHeaders, `${path}.requestHeaders`),
      headersMatch: new Map(headerPatterns.map(([name, value]) => [name, pattern(value, `${path}.expect.headersMatch.${name}`)])),
      secureCookies: secureCookies.map((name, index) => text(name, `${path}.expect.secureCookies[${index}]`)),
      bodyContains: expect.bodyContains === undefined
        ? undefined
        : text(expect.bodyContains, `${path}.expect.bodyContains`),
      bodyMatches: expect.bodyMatches === undefined ? undefined : pattern(expect.bodyMatches, `${path}.expect.bodyMatches`),
      httpsRedirectTo,
      httpsRedirectPath,
      followHttpsRedirects,
    };
  });
}
