type Timing = {
  attempts: number;
  timeoutMs: number;
  retryDelayMs: number;
};

export type SmokeTest = Timing & {
  name: string;
  url: URL;
  method: "GET" | "HEAD";
  status: number;
  headers: Headers;
  bodyContains?: string;
};

const timingFields = ["attempts", "timeoutMs", "retryDelayMs"];
const defaultTiming: Timing = { attempts: 1, timeoutMs: 5_000, retryDelayMs: 1_000 };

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

export function parseConfig(source: string, base?: string): SmokeTest[] {
  const config = mapping(Bun.YAML.parse(source), "configuration", ["defaults", "tests"]);
  const baseUrl = base === undefined ? undefined : httpUrl(base, "--base-url");
  const defaults = timing(mapping(config.defaults ?? {}, "defaults", timingFields), "defaults", defaultTiming);
  if (!Array.isArray(config.tests) || config.tests.length === 0) {
    throw new Error("tests must be a non-empty list");
  }

  return config.tests.map((value, index) => {
    const path = `tests[${index}]`;
    const test = mapping(value, path, ["name", "url", "method", "expect", ...timingFields]);
    const expect = mapping(test.expect ?? {}, `${path}.expect`, ["status", "headers", "bodyContains"]);
    const method = test.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      throw new Error(`${path}.method must be GET or HEAD`);
    }
    if (method === "HEAD" && expect.bodyContains !== undefined) {
      throw new Error(`${path}.expect.bodyContains requires GET`);
    }

    const headers = new Headers();
    for (const [name, value] of Object.entries(mapping(expect.headers ?? {}, `${path}.expect.headers`))) {
      headers.set(name, text(value, `${path}.expect.headers.${name}`));
    }

    return {
      ...timing(test, path, defaults),
      name: text(test.name, `${path}.name`),
      url: httpUrl(text(test.url, `${path}.url`), `${path}.url`, baseUrl),
      method,
      status: integer(expect.status ?? 200, `${path}.expect.status`, 200, 599),
      headers,
      bodyContains: expect.bodyContains === undefined
        ? undefined
        : text(expect.bodyContains, `${path}.expect.bodyContains`),
    };
  });
}
