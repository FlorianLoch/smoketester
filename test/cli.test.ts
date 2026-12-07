import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let startupRequests = 0;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/":
        return new Response("Homepage fixture");
      case "/starting":
        startupRequests += 1;
        return new Response("Ready", { status: startupRequests < 3 ? 503 : 200 });
      case "/old":
        return new Response(null, { status: 301, headers: { Location: "/" } });
      case "/upgrade":
        return new Response(null, { status: 308, headers: { Location: url.searchParams.get("to") ?? "https://site.invalid/" } });
      case "/host":
        return new Response(request.headers.get("host"));
      case "/protected": {
        const headers = new Headers({
          "WWW-Authenticate": 'Basic realm="fixture"',
          "X-CSRF-Token": "fixture-token",
        });
        headers.append("Set-Cookie", "session=one; Secure; HttpOnly");
        headers.append("Set-Cookie", "csrf=two; HttpOnly; Secure");
        return new Response("Protected\nFixture", { status: 401, headers });
      }
      case "/method":
        return new Response(null, { status: request.method === "HEAD" ? 204 : 405 });
      default:
        return new Response("Custom missing-page fixture", { status: 404 });
    }
  },
});
afterAll(() => server.stop(true));

async function cli(config: string, ...args: string[]) {
  const directory = await mkdtemp(join(tmpdir(), "smoketester-test-"));
  try {
    await Bun.write(join(directory, "smoke-tests.yaml"), config);
    const command = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli.ts"), ...args], {
      cwd: directory,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      command.exited,
      new Response(command.stdout).text(),
      new Response(command.stderr).text(),
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("checks static content, expected 404s, redirects, and HEAD requests", async () => {
  const result = await cli(`
tests:
  - name: Home
    url: /
    expect:
      bodyContains: Homepage fixture
  - name: Missing page
    url: /absent
    expect:
      status: 404
      bodyContains: Custom missing-page fixture
  - name: Redirect
    url: /old
    expect:
      status: 301
      headers:
        Location: /
  - name: HEAD request
    method: HEAD
    url: /method
    expect:
      status: 204
`, "--base-url", server.url.href);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("4/4 passed");
  expect(result.stderr).toBe("");
});

test("retries before reporting a pass", async () => {
  const result = await cli(`
defaults:
  attempts: 4
  retryDelayMs: 1
tests:
  - name: Startup
    url: ${new URL("starting", server.url)}
`, "--json");
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    passed: 1,
    failed: 0,
    tests: [{ name: "Startup", passed: true, attempts: 3 }],
  });
});

test("reports failures in the exit code and still runs later checks", async () => {
  const result = await cli(`
tests:
  - name: Wrong status
    url: /absent
  - name: Wrong body
    url: /
    expect:
      bodyContains: Another homepage
  - name: Home
    url: /
`, "--json", "--base-url", server.url.href);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    passed: 1,
    failed: 2,
    tests: [
      { error: "Expected HTTP 200, received 404" },
      { error: "Response body did not contain the expected text" },
      { name: "Home", passed: true },
    ],
  });
});

test("rejects a typo in the configuration", async () => {
  const result = await cli(`
tests:
  - name: Home
    url: /
    expect:
      stats: 200
`, "--base-url", server.url.href);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("tests[0].expect has an unknown field: stats");
});

test("accepts HTTPS redirects only to declared hosts", async () => {
  const result = await cli(`
tests:
  - name: Valid HTTPS redirect
    url: /upgrade
    expect:
      httpsRedirectTo: [site.invalid]
  - name: Wrong hostname
    url: /upgrade?to=https://elsewhere.invalid/
    expect:
      httpsRedirectTo: [site.invalid]
  - name: Insecure redirect
    url: /upgrade?to=http://site.invalid/
    expect:
      httpsRedirectTo: [site.invalid]
`, "--json", "--base-url", server.url.href);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    passed: 1,
    failed: 2,
    tests: [
      { passed: true },
      { error: "Expected an HTTPS redirect to site.invalid" },
      { error: "Expected an HTTPS redirect to site.invalid" },
    ],
  });
});

test("pins the connection to an origin IP while preserving the original Host header", async () => {
  const host = `site.invalid:${server.port}`;
  const result = await cli(`
tests:
  - name: Original host
    url: http://${host}/host
    expect:
      bodyContains: ${JSON.stringify(host)}
`, "--origin", "127.0.0.1");
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("1/1 passed");
});

test("matches challenge headers and checks each secure cookie", async () => {
  const result = await cli(`
tests:
  - name: Protected app
    url: /protected
    expect:
      status: [401, 403]
      headersMatch:
        WWW-Authenticate: '^Basic '
        X-CSRF-Token: '\\S+'
      secureCookies: [session, csrf]
      bodyMatches: 'protected.*fixture'
  - name: Missing cookie
    url: /protected
    expect:
      status: 401
      secureCookies: [missing]
`, "--json", "--base-url", server.url.href);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    passed: 1,
    failed: 1,
    tests: [{ passed: true }, { error: "Cookie missing must be present, Secure, and HttpOnly" }],
  });
});

test("rejects HTTPS redirects that leave the declared hostnames", async () => {
  const result = await cli(`
tests:
  - name: External redirect
    url: /upgrade?to=https://elsewhere.invalid/
    followHttpsRedirects: [site.invalid]
`, "--base-url", server.url.href);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toContain("Redirect left the allowed HTTPS hostnames");
});
