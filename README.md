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
| `expect.status` | `200` by default. Redirect responses are checked directly. |
| `expect.bodyContains` | Optional case-sensitive substring in a GET response. |
| `expect.headers` | Optional mapping of case-insensitive header names to exact string values. |
| `attempts`, `timeoutMs`, `retryDelayMs` | Default to `1`, `5000`, and `1000`. Set shared values under `defaults` or override them on an individual check. |

## Run it

Set up the [Bun version](https://bun.com/docs/installation) in `package.json`.
From this checkout, run the CLI directly.

```sh
bun src/cli.ts /path/to/smoke-tests.yaml --base-url http://127.0.0.1:5000
```

From a project with SSH read access to the private GitHub repository, use the tagged version directly.

```sh
bunx --package 'git+ssh://git@github.com/FlorianLoch/smoketester.git#v0.1.0' \
  smoketester smoke-tests.yaml --base-url http://127.0.0.1:5000
```

The CLI uses `smoke-tests.yaml` from the current directory when no filename is supplied.
Use `--json` for machine-readable results.
Exit codes are `0` for success, `1` for a failed check, and `2` for invalid configuration or arguments.

### GitHub Actions

Install Bun and start your application or test container in the calling workflow.
Download a pinned revision of this private repository with a fine-grained token or GitHub App installation token that has **Contents: read** on `FlorianLoch/smoketester`.
The calling workflow's default `GITHUB_TOKEN` is scoped to the calling repository.
Store the read credential as `SMOKETESTER_READ_TOKEN` or use the output of a GitHub App token step. [GitHub token permissions](https://docs.github.com/en/actions/concepts/security/github_token)

```yaml
- name: Run HTTP smoke tests
  shell: bash
  env:
    GH_TOKEN: ${{ secrets.SMOKETESTER_READ_TOKEN }}
    SMOKETESTER_REF: v0.1.0
  run: |
    archive="$(mktemp --suffix=.tgz)"
    trap 'rm -f -- "$archive"' EXIT
    gh api "repos/FlorianLoch/smoketester/tarball/$SMOKETESTER_REF" > "$archive"
    bunx --package "file:$archive" smoketester smoke-tests.yaml --base-url http://127.0.0.1:5000
```

Use the port published by your fixture container for `--base-url`.
This repository's CI tests the private archive install with its own token.

## Develop

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
```
