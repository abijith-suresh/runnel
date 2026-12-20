import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { ERRORS, type OperationName, type Reply, RunnelError } from "../protocol.ts";
import { version } from "../shared/runtime.ts";
import { call } from "./connect.ts";
import { exportDocuments } from "./export.ts";
import { prompt, readInput } from "./input.ts";

export class Usage extends Error {}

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
type Command = OperationName | "export" | "guide";
type Spec = {
  operand?: "env" | "connection" | "collection" | "path";
  options?: Record<string, string>;
  help: string;
};
const commands: Partial<Record<Command, Spec>> = {
  guide: { help: `Print the offline guide [${topics.join("|")}].` },
  ls: {
    options: { refresh: "Refresh known databases" },
    help: "List environments and connections.",
  },
  add: {
    operand: "env",
    options: connection,
    help: "Save a connection offline at a hidden prompt. The default name is primary.",
  },
  "connection rotate": {
    operand: "connection",
    options: env,
    help: "Check and replace a credential at a hidden prompt. Requires -e.",
  },
  "connection remove": {
    operand: "connection",
    options: env,
    help: "Remove a connection and its credential. Requires -e.",
  },
  "connection test": {
    operand: "connection",
    options: env,
    help: "Connect and refresh known databases. Requires -e.",
  },
  "environment remove": { operand: "env", help: "Remove an environment and all its credentials." },
  "settings get": { help: "Print settings. Also available as runnel settings." },
  "settings set": {
    help: "Change one or more settings. Idle timeouts apply on the next server start.",
    options: {
      "idle-timeout-ms": "Idle server lifetime in ms, 0 keeps it running",
      "pool-idle-timeout-ms": "Idle client lifetime in ms, 0 keeps it open",
      "script-timeout-ms": "Default script deadline in ms, 0 disables it",
      "history-enabled": "true or false",
      "history-limit": "Number of recent operations (10–1000)",
      theme: "system, light or dark",
    },
  },
  history: { help: "Show recent terminal operations, newest first." },
  list: { options: target, help: "List collections." },
  describe: {
    operand: "collection",
    options: { ...target, ...format },
    help: "Show collection metadata and indexes.",
  },
  find: { operand: "collection", options: find, help: "Find documents." },
  count: {
    operand: "collection",
    options: { ...target, ...filter },
    help: "Count matching documents.",
  },
  aggregate: {
    operand: "collection",
    options: {
      ...target,
      ...format,
      pipeline: "Required JSON or EJSON pipeline array",
      limit: find.limit,
    },
    help: "Run an aggregation pipeline. It may write data.",
  },
  export: {
    operand: "collection",
    options: { ...find, output: "Required new file path" },
    help: "Save a bounded document array without replacing an existing file.",
  },
  run: {
    operand: "path",
    options: {
      ...target,
      ...format,
      args: "Plain JSON arguments (default {})",
      timeout: "Duration such as 1500ms, 30s, 5m or 1h, or 0 to disable",
    },
    help: "Run a script. Use -- <args...> for an array of strings.",
  },
  "server status": { help: "Check whether the server is running." },
  "server stop": { help: "Stop the server and cancel active work." },
  ui: {
    options: { open: "Open the link in your browser" },
    help: "Print a single-use browser link valid for 60 seconds.",
  },
};
const shorts: Record<string, string> = { env: "e", connection: "c", db: "d" };
const files = new Set(["filter", "projection", "sort", "pipeline", "args"]);
const flags = new Set(["open", "refresh"]);
function help(command: string) {
  const lines: string[] = [];
  for (const [name, { operand, options = {}, help }] of Object.entries(commands)) {
    if (command && command !== name && !name.startsWith(`${command} `)) continue;
    const usage = [name, operand && `<${operand}>`, Object.keys(options).length ? "[options]" : ""]
      .filter(Boolean)
      .join(" ");
    lines.push(`  runnel ${usage.padEnd(42)} ${help}`);
    if (!command) continue;
    for (const [key, description] of Object.entries(options)) {
      const short = shorts[key];
      const flag = `${short ? `-${short}, ` : ""}--${key}${flags.has(key) ? "" : files.has(key) ? ` <json> | --${key}-file <file>` : " <value>"}`;
      lines.push(`    ${flag.padEnd(46)} ${description}`);
    }
  }
  if (!lines.length) throw new Usage("Unknown command.");
  return [
    "Runnel — named database access for agents",
    "",
    ...lines,
    "",
    "Omit -e, -c or -d when there is one choice. Only non-system databases are inferred.",
    "Use - as an input filename to read stdin.",
    "Run runnel help <command> for options, --version for the version, or runnel guide for examples.",
  ].join("\n");
}

function guide(topic = "overview") {
  if (!topics.includes(topic)) throw new Usage(`Choose a guide topic from ${topics.join(", ")}.`);
  const url = new URL(
    version === "dev" ? "../../skills/runnel/SKILL.md" : "../skills/runnel/SKILL.md",
    import.meta.url
  );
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
  const command = windows ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, windows ? ["url.dll,FileProtocolHandler", url] : [url], {
    stdio: "ignore",
    windowsHide: true,
  });
  child.once("error", () =>
    process.stderr.write("Cannot open the browser. Use the printed link.\n")
  );
  child.unref();
}

export async function execute(argv: string[]): Promise<string | Reply<unknown>> {
  if (argv.length === 1 && ["--version", "-v"].includes(String(argv[0]))) return version;
  if (!argv.length || argv[0] === "help") return help(argv.slice(1).join(" "));
  const stop = argv.indexOf("--");
  const args = stop < 0 ? argv : argv.slice(0, stop);
  const positional = stop < 0 ? undefined : argv.slice(stop + 1);
  const name = args.shift() ?? "";
  const group = ["connection", "environment", "settings", "server"].includes(name);
  const action = group && args[0] && !args[0].startsWith("-") ? args.shift() : undefined;
  const command = (action ? `${name} ${action}` : name) as Command;
  if (args.includes("--help") || args.includes("-h") || ["--help", "-h"].includes(name))
    return help(name.startsWith("-") ? "" : command);
  if (name === "settings" && !action && !args.length) return call("settings get", {});
  const spec = Object.hasOwn(commands, command) ? commands[command] : undefined;
  if (!spec) throw new Usage("Unknown command or missing action.");
  const options: Record<string, { type: "string" | "boolean"; short?: string }> = {};
  for (const key of Object.keys(spec.options ?? {})) {
    const short = shorts[key];
    options[key] = { type: flags.has(key) ? "boolean" : "string", ...(short ? { short } : {}) };
    if (files.has(key)) options[`${key}-file`] = { type: "string" };
  }
  const invalid = () => new Usage(`Invalid arguments. Run runnel help ${command} for usage.`);
  if (positional && command !== "run") throw invalid();
  const parse = () => parseArgs({ args, options, tokens: true, allowPositionals: true });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse();
  } catch {
    throw invalid();
  }
  const { positionals, values, tokens } = parsed;
  if (tokens.filter((t) => t.kind === "option").length !== Object.keys(values).length)
    throw invalid();
  if (command === "guide") {
    if (positionals.length > 1) throw invalid();
    return guide(positionals[0]);
  }
  if (positionals.length !== Number(!!spec.operand)) throw invalid();
  const input: Record<string, unknown> = {};
  if (spec.operand) input[spec.operand] = positionals[0];
  const sources = new Map<string, string>();
  for (const [key, raw] of Object.entries(values)) {
    if (!raw) throw invalid();
    if (key.endsWith("-file")) {
      const stem = key.slice(0, -5);
      if (stem in values || (raw === "-" && [...sources.values()].includes("-"))) throw invalid();
      sources.set(stem, String(raw));
    } else if (key !== "output" && key !== "open") {
      const field =
        key === "timeout" ? "timeoutMs" : key.replace(/-./g, (s) => s.slice(1).toUpperCase());
      input[field] = typeof raw === "string" ? value(key, raw) : raw;
    }
  }
  if (
    (command.startsWith("connection ") && !input["env"]) ||
    (command === "aggregate" && !input["pipeline"] && !sources.has("pipeline")) ||
    (command === "settings set" && !Object.keys(input).length) ||
    (command === "export" && !values["output"]) ||
    (positional && ("args" in input || sources.has("args")))
  )
    throw invalid();
  for (const [key, file] of sources) input[key] = await readInput(file);
  if (command === "run") {
    input["path"] = resolve(String(input["path"]));
    if (positional) input["args"] = positional;
    else if (typeof input["args"] === "string") {
      try {
        input["args"] = JSON.parse(input["args"], (_, v) => {
          if (
            typeof v === "number" &&
            (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))
          )
            throw new Error();
          return v;
        });
      } catch {
        throw new RunnelError("InputInvalid");
      }
    }
  }
  if (command === "add" || command === "connection rotate") {
    input["connection"] ??= "primary";
    const catalog = await call("ls", {});
    if (!catalog.ok) return catalog;
    const env = catalog.data.environments.find((e) => e.name === input["env"]);
    const exists = env?.connections.some((c) => c.name === input["connection"]);
    if (command === "add" && exists) throw new RunnelError("NameTaken");
    if (command === "connection rotate" && !exists)
      throw new RunnelError(env ? "ConnectionNotFound" : "EnvironmentNotFound");
    input["uri"] = await prompt();
  }
  if (command === "export") return exportDocuments(String(values["output"]), input);
  if (command === "ui") {
    const reply = await call("ui", {});
    if (!reply.ok) return reply;
    if (values["open"]) await openBrowser(reply.data.url);
    return reply.data.url;
  }
  return call(command, input);
}
