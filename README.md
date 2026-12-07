# smoketester

Run HTTP smoke tests from a `smoke-tests.yaml` file with Bun.
The calling project owns its build, container startup, and test fixtures.
A project can use its own shell script for checks that need more than HTTP requests.

## Write the checks

Copy [examples/smoke-tests.yaml](examples/smoke-tests.yaml) into your project.
For example, after starting a web container and exposing its fixture site on a local port, check the homepage and custom 404.

```yaml
defaults:
  attempts: 5
  timeoutMs: 5000
  retryDelayMs: 1000

tests:
  - name: Homepage
    url: /
    expect:
      bodyContains: Homepage fixture

  - name: Custom 404
    url: /.well-known/smoke-test-missing
    expect:
      status: 404
      bodyContains: Custom missing-page fixture
```

Provide `--base-url` for relative paths.
Absolute URLs work directly, for example when testing public domains and aliases after deployment.

| Field | Default and behavior |
| --- | --- |
| `name`, `url` | Required for each check. |
| `method` | `GET` by default, with `HEAD` also supported. |
| `expect.status` | One status or a list of allowed statuses. Defaults to `200`, or any of `301`, `302`, `303`, `307`, and `308` with `expect.httpsRedirectTo`. |
| `expect.bodyContains` | Optional case-sensitive substring in a GET response. |
| `expect.bodyMatches` | Optional case-insensitive regular expression for a GET response. A dot can match a newline. |
| `expect.headers` | Optional mapping of case-insensitive header names to exact string values. |
| `expect.headersMatch` | Optional mapping of header names to regular expressions. The specified headers must be present. |
| `expect.secureCookies` | Optional list of cookies that must each be present with `Secure` and `HttpOnly`. |
| `requestHeaders` | Optional request headers for public or deliberately invalid credentials. Keep real credentials out of configuration committed to Git. |
| `expect.httpsRedirectTo` | Optional list of allowed hostnames for an HTTPS redirect destination. |
| `expect.httpsRedirectPath` | Optional expected pathname for that HTTPS redirect destination. |
| `followHttpsRedirects` | Optional list of allowed HTTPS hostname destinations for following up to five redirects. By default, the first response is checked directly. |
| `attempts`, `timeoutMs`, `retryDelayMs` | Default to `1`, `5000`, and `1000`. Set shared values under `defaults` or override them on an individual check. |

## Run it

Set up the [Bun version](https://bun.com/docs/installation) in `package.json`.
From this checkout, run the CLI directly.

```sh
bun src/cli.ts /path/to/smoke-tests.yaml --base-url http://127.0.0.1:5000
```

From another project, use the tagged version directly from GitHub.

```sh
bunx --package 'git+https://github.com/FlorianLoch/smoketester.git#v0.4.0' \
  smoketester smoke-tests.yaml --base-url http://127.0.0.1:5000
```

The CLI uses `smoke-tests.yaml` from the current directory when no filename is supplied.
Use `--origin 127.0.0.1` on a proxy host to connect directly to that IP while preserving the URL's port, HTTP Host header, TLS server name, and certificate verification.
Use `--json` for machine-readable results.
Exit codes are `0` for success, `1` for a failed check, and `2` for invalid configuration or arguments.

### GitHub Actions

Check out the calling repository and start its application or fixture container before invoking the composite action.
The action installs the Bun version from its own `package.json` and runs the CLI from the same Git ref.

```yaml
- name: Run HTTP smoke tests
  uses: FlorianLoch/smoketester@v0.4.0
  with:
    config: smoke-tests.yaml
    base-url: http://127.0.0.1:5000
```

The `config` input defaults to `smoke-tests.yaml` in the calling repository.
Set `base-url` to the URL of the running fixture or omit it when every test uses an absolute URL.
The optional `origin` input behaves like the CLI's `--origin` flag.
For reproducible runs, pin `uses` to the full release commit SHA and add `# v0.4.0` so Renovate can track updates.

## Develop

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
```
