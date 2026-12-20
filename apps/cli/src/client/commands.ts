import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { ERRORS, type OperationName, type Reply, RunnelError } from "../protocol.ts";
import { version } from "../shared/runtime.ts";
import { call, system32 } from "./connect.ts";
import { exportDocuments } from "./export.ts";
import { prompt, readInput } from "./input.ts";

export class Usage extends Error {}

type Values = Record<string, unknown> & {
  env?: string;
  connection?: string;
  topic?: string;
  path?: string;
  args?: unknown;
  open?: boolean;
  output?: string;
};
type Handler = (values: Values) => Promise<string | Reply<unknown>>;
type Command = {
  operand?: "env" | "connection" | "collection" | "path" | "topic";
  options?: Record<string, string>;
  required?: string;
  help: string;
  example?: string;
} & ({ name: OperationName; run?: Handler } | { name: "guide" | "export"; run: Handler });

const env = { env: "Environment name" };
const connection = { connection: "Connection name" };
const target = { ...env, ...connection, db: "Database name" };
const format = { format: "ejson (default) or json" };
const filter = { filter: "JSON or EJSON filter" };
const find = {
  ...target,
  ...format,
  ...filter,
  projection: "Fields to return",
  sort: "Sort order",
  limit: "Document limit (default 100, maximum 1000)",
  skip: "Documents to skip",
};
const topics = ["overview", "query", "scripts", "management", "errors", "all"];
const commands: Command[] = [
  {
    name: "guide",
    operand: "topic",
    help: `Print the offline guide [${topics.join("|")}].`,
    example: "query",
    run: async ({ topic }) => guide(topic),
  },
  {
    name: "ls",
    options: { refresh: "Refresh known databases" },
    help: "List environments and connections.",
    example: "--refresh",
  },
  {
    name: "add",
    operand: "env",
    options: connection,
    help: "Save a connection offline at a hidden prompt. The default name is primary.",
    example: "work -c reports",
    run: register("add"),
  },
  {
    name: "connection rotate",
    operand: "connection",
    options: env,
    required: "env",
    help: "Check and replace a credential at a hidden prompt.",
    example: "reports -e work",
    run: register("connection rotate"),
  },
  {
    name: "connection remove",
    operand: "connection",
    options: env,
    required: "env",
    help: "Remove a connection and its credential.",
    example: "reports -e work",
  },
  {
    name: "connection test",
    operand: "connection",
    options: env,
    required: "env",
    help: "Connect and refresh known databases.",
    example: "reports -e work",
  },
  {
    name: "environment remove",
    operand: "env",
    help: "Remove an environment and all its credentials.",
    example: "work",
  },
  { name: "settings get", help: "Print settings. Also available as runnel settings." },
  {
    name: "settings set",
    help: "Change one or more settings. Idle timeouts apply on the next server start.",
    example: "--idle-timeout-ms 600000",
    options: {
      "idle-timeout-ms": "Idle server lifetime in ms, 0 keeps it running",
      "pool-idle-timeout-ms": "Idle client lifetime in ms, 0 keeps it open",
      "script-timeout-ms": "Default script deadline in ms, 0 disables it",
      "history-enabled": "Record terminal queries (true or false)",
      "history-limit": "Number of recent operations (10–1000)",
      theme: "Browser theme (system, light or dark)",
    },
    run: async (input) => {
      if (!Object.keys(input).length)
        throw new Usage("Supply at least one setting. Run runnel help settings set for options.");
      return call("settings set", input);
    },
  },
  { name: "history", help: "Show recent terminal operations, newest first." },
  { name: "list", options: target, help: "List collections.", example: "-e work -d sales" },
  {
    name: "describe",
    operand: "collection",
    options: { ...target, ...format },
    help: "Show collection metadata and indexes.",
    example: "orders",
  },
  {
    name: "find",
    operand: "collection",
    options: find,
    help: "Find documents.",
    example: "orders --limit 5",
  },
  {
    name: "count",
    operand: "collection",
    options: { ...target, ...filter },
    help: "Count matching documents.",
    example: "orders --filter-file query.json",
  },
  {
    name: "aggregate",
    operand: "collection",
    options: { ...target, ...format, pipeline: "JSON or EJSON pipeline array", limit: find.limit },
    required: "pipeline",
    help: "Run an aggregation pipeline. It may write data.",
    example: "orders --pipeline-file stages.json",
  },
  {
    name: "export",
    operand: "collection",
    options: { ...find, output: "New file path" },
    required: "output",
    help: "Save a bounded document array without replacing an existing file.",
    example: "orders --output orders.json --limit 20",
    run: ({ output, ...input }) => exportDocuments(String(output), input),
  },
  {
    name: "run",
    operand: "path",
    options: {
      ...target,
      ...format,
      args: "Plain JSON arguments (default {})",
      timeout: "Duration such as 1500ms, 30s, 5m or 1h, or 0 to disable",
    },
    help: "Run a script. Use -- <args...> for an array of strings.",
    example: "report.mjs --timeout 30s -- weekly",
    run: async ({ path, args, ...input }) => {
      if (typeof args === "string") {
        try {
          // The protocol takes a JSON value. Non-finite numbers would silently turn into null.
          args = JSON.parse(args, (_, v) => {
            if (typeof v === "number" && !Number.isFinite(v)) throw new Error();
            return v;
          });
        } catch {
          throw new RunnelError("InputInvalid");
        }
      }
      return call("run", { ...input, path: resolve(String(path)), cwd: process.cwd(), args });
    },
  },
  { name: "server status", help: "Check whether the server is running." },
  { name: "server stop", help: "Stop the server and cancel active work." },
  {
    name: "ui",
    options: { open: "Open the link in your browser" },
    help: "Print a single-use browser link valid for 60 seconds.",
    example: "--open",
    run: async ({ open }) => {
      const reply = await call("ui", {});
      if (!reply.ok) return reply;
      if (open) await openBrowser(reply.data.url);
      return reply.data.url;
    },
  },
];

function register(operation: "add" | "connection rotate"): Handler {
  return async ({ env, connection = "primary" }) => {
    const catalog = await call("ls", {});
    if (!catalog.ok) return catalog;
    const group = catalog.data.environments.find((e) => e.name === env);
    const exists = group?.connections.some((c) => c.name === connection);
    if (operation === "add" && exists) throw new RunnelError("NameTaken");
    if (operation === "connection rotate" && !exists)
      throw new RunnelError(group ? "ConnectionNotFound" : "EnvironmentNotFound");
    return call(operation, { env, connection, uri: (await prompt()).trim() });
  };
}

const shorts: Record<string, string> = { env: "e", connection: "c", db: "d" };
const files = new Set(["filter", "projection", "sort", "pipeline", "args"]);
const flags = new Set(["open", "refresh"]);
function help(command: string) {
  const lines: string[] = [];
  for (const { name, operand, options = {}, required, help, example } of commands) {
    if (command && command !== name && !name.startsWith(`${command} `)) continue;
    const arg = operand === "topic" ? "[topic]" : operand && `<${operand}>`;
    const mandatory = required && `--${required} <value>`;
    const usage = [
      name,
      arg,
      mandatory,
      Object.keys(options).length > Number(!!required) ? "[options]" : "",
      name === "run" && "[-- <args...>]",
    ]
      .filter(Boolean)
      .join(" ");
    lines.push(`  runnel ${usage.padEnd(46)} ${help}`);
    if (!command) continue;
    for (const [key, description] of Object.entries(options)) {
      const short = shorts[key];
      const suffix = flags.has(key)
        ? ""
        : files.has(key)
          ? ` <json> | --${key}-file <file>`
          : " <value>";
      lines.push(
        `    ${`${short ? `-${short}, ` : ""}--${key}${suffix}`.padEnd(46)} ${description}`
      );
    }
    lines.push(`  Example   runnel ${name} ${example ?? ""}`.trimEnd(), "");
  }
  if (!lines.length) throw new Usage("Unknown command.");
  return [
    "Runnel — named database access for agents",
    "",
    ...lines,
    "",
    "Omit -e, -c or -d on queries when there is one choice. Only non-system databases are inferred.",
    "Use - as an input filename to read stdin.",
    "Run runnel help <command> for options, --version for the version, or runnel guide for examples.",
  ].join("\n");
}
function guide(topic = "overview") {
  if (!topics.includes(topic)) throw new Usage(`Choose a guide topic from ${topics.join(", ")}.`);
  const url = new URL("../skills/runnel/SKILL.md", import.meta.url);
  const body = readFileSync(url, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const sections = body.split(/(?=^## )/m);
  return sections
    .filter((s) => topic === "all" || s.split(/\r?\n/, 1)[0]?.toLowerCase() === `## ${topic}`)
    .map((s) => {
      if (!s.startsWith("## Errors")) return s;
      const codes = Object.entries(ERRORS).map(([key, message]) => `- ${key}. ${message}`);
      return [s.trimEnd(), "", "### Diagnostic codes", "", ...codes, "", ""].join("\n");
    })
    .join("")
    .trim();
}

function value(key: string, text: string) {
  if (key === "timeout") {
    const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000 };
    if (text === "0") return 0;
    const match = /^(\d+)(ms|s|m|h)$/.exec(text);
    if (!match) throw new Usage("Use --timeout with a duration such as 30s, or 0.");
    return Number(match[1]) * Number(units[String(match[2])]);
  }
  if (key.endsWith("-ms") || ["limit", "skip", "history-limit"].includes(key)) {
    if (!/^\d+$/.test(text)) throw new Usage(`--${key} requires a nonnegative integer.`);
    return Number(text);
  }
  if (key === "history-enabled") {
    if (text !== "true" && text !== "false")
      throw new Usage("Use --history-enabled true or false.");
    return text === "true";
  }
  return text;
}

async function openBrowser(url: string) {
  const { spawn } = await import("node:child_process");
  const windows = process.platform === "win32";
  const command = windows
    ? system32("rundll32.exe")
    : process.platform === "darwin"
      ? "open"
      : "xdg-open";
  const child = spawn(command, windows ? ["url.dll,FileProtocolHandler", url] : [url], {
    stdio: "ignore",
    windowsHide: true,
  });
  child.once("error", () =>
    process.stderr.write("Cannot open the browser. Use the printed link.\n")
  );
  child.unref();
}

async function parse(command: Command, args: string[], trailing?: string[]) {
  const options: Record<string, { type: "string" | "boolean"; short?: string }> = {};
  for (const key of Object.keys(command.options ?? {})) {
    const short = shorts[key];
    options[key] = { type: flags.has(key) ? "boolean" : "string", ...(short ? { short } : {}) };
    if (files.has(key)) options[`${key}-file`] = { type: "string" };
  }
  // parseArgs' own errors print values, so only use names from our table.
  const { tokens, positionals } = parseArgs({
    args,
    options,
    tokens: true,
    strict: false,
    allowPositionals: true,
  });
  const input: Values = {};
  const { operand, required } = command;
  if (positionals.length > Number(!!operand)) throw new Usage("Unexpected argument.");
  if (operand) {
    const arg = positionals[0];
    if (!arg && operand !== "topic") throw new Usage(`Missing <${operand}> argument.`);
    if (arg) input[operand] = arg;
  }
  const sources = new Map<string, string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    const { name: key, value: raw, inlineValue } = token;
    if (!Object.hasOwn(options, key))
      throw new Usage(`Unknown option. Run runnel help ${command.name} for usage.`);
    const stem = key.replace(/-file$/, "");
    const field =
      stem === "timeout" ? "timeoutMs" : stem.replace(/-./g, (s) => s.slice(1).toUpperCase());
    if (field in input || sources.has(field))
      throw new Usage(`Supply --${stem} only once, inline or from a file where supported.`);
    if (flags.has(key)) {
      if (raw !== undefined) throw new Usage(`--${key} does not take a value.`);
      input[field] = true;
    } else {
      if (!raw || (!inlineValue && raw.startsWith("-") && raw !== "-"))
        throw new Usage(`--${key} requires a value.`);
      if (key.endsWith("-file")) sources.set(field, raw);
      else input[field] = value(key, raw);
    }
  }
  if (required && !(required in input) && !sources.has(required))
    throw new Usage(`Supply --${required}${files.has(required) ? ` or --${required}-file` : ""}.`);
  if (trailing) {
    if (!("args" in options)) throw new Usage("Only run accepts trailing arguments after --.");
    if ("args" in input || sources.has("args"))
      throw new Usage("Choose --args, --args-file or -- <args...>.");
    input.args = trailing;
  }
  if ([...sources.values()].filter((path) => path === "-").length > 1)
    throw new Usage("Only one input file can read stdin.");
  for (const [key, path] of sources) input[key] = await readInput(path);
  return input;
}

export async function execute(argv: string[]): Promise<string | Reply<unknown>> {
  if (argv.length === 1 && ["--version", "-v"].includes(String(argv[0]))) return version;
  if (!argv.length || argv[0] === "help") return help(argv.slice(1).join(" "));
  const stop = argv.indexOf("--");
  const args = stop < 0 ? argv : argv.slice(0, stop);
  const name = args.shift() ?? "";
  if (name === "--help" || name === "-h") return help("");
  const group = commands.some((c) => c.name.startsWith(`${name} `));
  const action = group && args[0] && !args[0].startsWith("-") ? args.shift() : undefined;
  const key = action ? `${name} ${action}` : name;
  if (args.includes("--help") || args.includes("-h")) return help(key);
  const command = commands.find((c) => c.name === (key === "settings" ? "settings get" : key));
  if (!command) throw new Usage(group ? "Missing or invalid action." : "Unknown command.");
  const input = await parse(command, args, stop < 0 ? undefined : argv.slice(stop + 1));
  return command.run ? command.run(input) : call(command.name as OperationName, input);
}
