#!/usr/bin/env bun
import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { version } from "../package.json";
import { parseConfig } from "./config";
import { runSmokeTest, type SmokeResult } from "./probe";

const help = `Usage: smoketester [smoke-tests.yaml] [options]

Run HTTP smoke tests described in a YAML file.
Use - as the filename to read the configuration from stdin.

Options:
  --base-url <url>  Resolve relative request paths against this URL
  --origin <ip>     Connect to this IP while keeping the URL hostname for HTTP and TLS
  --json            Write machine-readable results to stdout
  --version         Print the installed version
  -h, --help        Show this help

Exit codes: 0 all checks passed, 1 a check failed, 2 invalid configuration or arguments.
`;

function printResult(result: SmokeResult) {
  const label = result.passed ? "PASS" : "FAIL";
  const color = result.passed ? 32 : 31;
  const status = process.stdout.isTTY && !("NO_COLOR" in process.env)
    ? `\x1b[${color}m${label}\x1b[0m`
    : label;
  const attempts = result.attempts === 1 ? "" : `, ${result.attempts} attempts`;
  console.log(`${status}  ${result.name} (${result.durationMs} ms${attempts})`);
  if (result.error) {
    console.log(`      ${result.error}`);
  }
}

async function main(args: string[]): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        "base-url": { type: "string" },
        origin: { type: "string" },
        json: { type: "boolean" },
        version: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      process.stdout.write(help);
      return 0;
    }
    if (values.version) {
      console.log(version);
      return 0;
    }
    if (positionals.length > 1) {
      throw new Error("Provide one YAML file. See --help for usage.");
    }
    let origin = values.origin;
    if (origin !== undefined) {
      const family = isIP(origin);
      if (family === 6) origin = `[${origin}]`;
      if (family === 0 || !URL.canParse(`http://${origin}`)) {
        throw new Error("--origin must be an IPv4 or IPv6 address");
      }
    }

    const file = positionals[0] ?? "smoke-tests.yaml";
    let tests;
    try {
      const source = file === "-" ? await Bun.stdin.text() : await Bun.file(file).text();
      tests = parseConfig(source, values["base-url"]);
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    }

    const results: SmokeResult[] = [];
    for (const test of tests) {
      const result = await runSmokeTest(test, origin);
      results.push(result);
      if (!values.json) printResult(result);
    }

    const failed = results.filter((result) => !result.passed).length;
    const passed = results.length - failed;
    if (values.json) {
      console.log(JSON.stringify({ passed, failed, tests: results }, null, 2));
    } else {
      console.log(`\n${passed}/${results.length} passed`);
    }
    return failed ? 1 : 0;
  } catch (error) {
    console.error(`smoketester: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

process.exitCode = await main(process.argv.slice(2));
