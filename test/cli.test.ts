import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let startupRequests = 0;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    switch (path) {
      case "/":
        return new Response("Homepage fixture");
      case "/starting":
        startupRequests += 1;
        return new Response("Ready", { status: startupRequests < 3 ? 503 : 200 });
      case "/old":
        return new Response(null, { status: 301, headers: { Location: "/" } });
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
