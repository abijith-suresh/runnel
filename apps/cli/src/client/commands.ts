import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  ERRORS,
  LIMITS,
  type OperationName,
  type Reply,
  RunnelError,
  type Settings,
} from "../protocol.ts";
import { version } from "../shared/runtime.ts";
import { openUi } from "./browser.ts";
import { call } from "./connect.ts";
import { exportDocuments, exportRows } from "./export.ts";
import { prompt, readInput } from "./input.ts";

export class Usage extends Error {}

type Values = Record<string, unknown> & {
  env?: string;
  connection?: string;
  topic?: string;
  path?: string;
  args?: unknown;
  key?: string;
  value?: string;
  print?: boolean;
  offline?: boolean;
  output?: string;
};
type Handler = (values: Values) => Promise<string | Reply<unknown>>;
type Command = {
  /** Input fields taken by position, each with the name people see. */
  operands?: Record<string, string>;
  options?: Record<string, string>;
  required?: string;
  help: string;
  example?: string;
} & ({ name: OperationName; run?: Handler } | { name: ClientCommand; run: Handler });
type ClientCommand = "guide" | "export" | "config get";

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
const collection = { collection: "collection" };
const named = { operands: { connection: "name" }, options: env, required: "env" };
const topics = ["overview", "query", "scripts", "management", "errors", "all"];

/** Settings by the name people use. `read` returns undefined for a value it does not accept. */
type Setting = {
  field: keyof Settings;
  help: string;
  accepts: string;
  read: (text: string) => Settings[keyof Settings] | undefined;
};
const within = (value: number, [low, high]: readonly [number, number]) =>
  value >= low && value <= high ? value : undefined;
function timeout(
  field: "scriptTimeoutMs" | "idleTimeoutMs" | "poolIdleTimeoutMs",
  help: string
): Setting {
  const read = (text: string) => within(duration(text), LIMITS.settings[field]);
  return { field, help, accepts: "a duration such as 30s, 5m or 2h, or 0 for never", read };
}
const settings: Record<string, Setting> = {
  theme: {
    field: "theme",
    help: "Colors of the UI",
    accepts: "system, light or dark",
    read: (text) => (["system", "light", "dark"] as const).find((theme) => theme === text),
  },
  history: {
    field: "historyEnabled",
    help: "Keep a history of commands",
    accepts: "true or false",
    read: (text) => (text === "true" ? true : text === "false" ? false : undefined),
  },
  "history-limit": {
    field: "historyLimit",
    help: "How many commands to keep",
    accepts: `a whole number from ${LIMITS.settings.historyLimit.join(" to ")}`,
    read: (text) =>
      /^\d+$/.test(text) ? within(Number(text), LIMITS.settings.historyLimit) : undefined,
  },
  "script-timeout": timeout("scriptTimeoutMs", "When a running script is stopped"),
  "idle-timeout": timeout("idleTimeoutMs", "When an unused Runnel stops"),
  "pool-idle-timeout": timeout("poolIdleTimeoutMs", "When an unused database client closes"),
};

const groups: Record<string, Command[]> = {
  "Query data": [
    {
      name: "databases",
      options: { ...env, ...connection },
      help: "Connect and list the databases.",
      example: "-e work -c reports",
    },
    {
      name: "collections",
      options: target,
      help: "List the collections in a database.",
      example: "-e work -d sales",
    },
    {
      name: "tables",
      options: target,
      help: "List the tables and views in a database.",
      example: "-e work -d sales",
    },
    {
      name: "describe",
      operands: { name: "name" },
      options: { ...target, format: `${format.format}, for a collection` },
      help: "Show a table's columns and keys, or a collection's indexes.",
      example: "orders",
    },
    {
      name: "query",
      operands: { sql: "sql" },
      options: {
        ...target,
        "sql-file": "Read the SQL from a file, which may start with a comment",
        params: "JSON array with a value for $1, $2 and so on",
        limit: "Row limit (default 100, maximum 1000)",
        output: "Save the rows to this new file",
      },
      help: "Run one SQL statement. It may write data.",
      example: "'select * from orders where id = $1' --params '[7]'",
      run: ({ output, ...input }) =>
        output === undefined ? call("query", input) : exportRows(output, input),
    },
    {
      name: "find",
      operands: collection,
      options: find,
      help: "Find documents.",
      example: "orders --limit 5",
    },
    {
      name: "count",
      operands: collection,
      options: { ...target, ...filter },
      help: "Count matching documents.",
      example: "orders --filter-file query.json",
    },
    {
      name: "aggregate",
      operands: collection,
      options: {
        ...target,
        ...format,
        pipeline: "JSON or EJSON pipeline array",
        limit: find.limit,
      },
      required: "pipeline",
      help: "Run an aggregation pipeline. It may write data.",
      example: "orders --pipeline-file stages.json",
    },
    {
      name: "export",
      operands: collection,
      options: { ...find, output: "New file path" },
      required: "output",
      help: "Save documents to a new file.",
      example: "orders --output orders.json --limit 20",
      run: ({ output, ...input }) => exportDocuments(String(output), input),
    },
    {
      name: "run",
      operands: { path: "path" },
      options: {
        ...target,
        ...format,
        args: "Plain JSON arguments (default {})",
        timeout: "Duration such as 1500ms, 30s, 5m or 1h, or 0 for no limit",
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
  ],
  Connections: [
    { name: "connection list", help: "List environments, connections and databases." },
    {
      name: "connection add",
      ...named,
      options: { ...env, offline: "Save without connecting" },
      help: "Check and save a connection string at a hidden prompt.",
      example: "reports -e work",
      run: secret("connection add"),
    },
    {
      name: "connection replace",
      ...named,
      help: "Check and replace a connection string at a hidden prompt.",
      example: "reports -e work",
      run: secret("connection replace"),
    },
    {
      name: "connection rename",
      ...named,
      operands: { connection: "name", name: "new-name" },
      help: "Rename a connection.",
      example: "reports analytics -e work",
    },
    {
      name: "connection remove",
      ...named,
      help: "Remove a connection and its connection string.",
      example: "reports -e work",
    },
    {
      name: "environment rename",
      operands: { env: "name", name: "new-name" },
      help: "Rename an environment.",
      example: "work office",
    },
    {
      name: "environment remove",
      operands: { env: "name" },
      help: "Remove an environment and all its connections.",
      example: "work",
    },
  ],
  Settings: [
    {
      name: "config list",
      help: "Show every setting.",
      run: async () => settingsReply(await call("config list", {}), Object.keys(settings)),
    },
    {
      name: "config get",
      operands: { key: "key" },
      help: "Show one setting.",
      example: "theme",
      run: async ({ key = "" }) => {
        setting(key);
        return settingsReply(await call("config list", {}), [key]);
      },
    },
    {
      name: "config set",
      operands: { key: "key", value: "value" },
      help: "Change one setting. It applies at once.",
      example: "script-timeout 10m",
      run: async ({ key = "", value = "" }) => {
        const { field, accepts, read } = setting(key);
        const next = read(value);
        if (next === undefined) throw new Usage(`${key} takes ${accepts}.`);
        return settingsReply(await call("config set", { [field]: next }), [key]);
      },
    },
  ],
  "Runnel itself": [
    {
      name: "ui",
      options: { print: "Print the private link instead, in a terminal only" },
      help: "Open Runnel in your browser.",
      run: ({ print }) => openUi(print),
    },
    { name: "history", help: "Show recent commands, newest first." },
    {
      name: "guide",
      operands: { topic: "topic" },
      help: "Print the offline guide.",
      example: "query",
      run: async ({ topic }) => guide(topic),
    },
    { name: "server status", help: "Show whether Runnel is running." },
    { name: "server stop", help: "Stop Runnel and cancel its work." },
  ],
};
const commands = Object.values(groups).flat();

function secret(operation: "connection add" | "connection replace"): Handler {
  return async (input) => {
    const saved = await call("connection list", {});
    if (!saved.ok) return saved;
    const group = saved.data.environments.find((e) => e.name === input.env);
    const exists = group?.connections.some((c) => c.name === input.connection);
    const add = operation === "connection add";
    if (add && exists) throw new RunnelError("NameTaken");
    if (!add && !exists)
      throw new RunnelError(group ? "ConnectionNotFound" : "EnvironmentNotFound");
    const reply = await call(operation, { ...input, uri: (await prompt()).trim() });
    if (add && !reply.ok && !input.offline && /^(Database|Auth)/.test(reply.error.code))
      reply.error.message += " Nothing was saved. Use --offline to save without connecting.";
    return reply;
  };
}

function setting(key: string) {
  const known = Object.hasOwn(settings, key) && settings[key];
  if (!known) throw new Usage(`Choose a setting from ${Object.keys(settings).join(", ")}.`);
  return known;
}
function settingsReply(reply: Reply<Settings>, keys: string[]): Reply<unknown> {
  if (!reply.ok) return reply;
  const shown = keys.map((key) => {
    const { field } = setting(key);
    const value = reply.data[field];
    return [key, field.endsWith("Ms") ? durationText(Number(value)) : value];
  });
  return { ...reply, data: Object.fromEntries(shown) };
}

const units = { h: 3600000, m: 60000, s: 1000, ms: 1 };
function duration(text: string) {
  if (text === "0") return 0;
  const [, count, unit] = /^(\d+)(ms|s|m|h)$/.exec(text) ?? [];
  return Number(count) * units[unit as keyof typeof units];
}
function durationText(ms: number) {
  if (!ms) return "0";
  const [unit, size] = Object.entries(units).find(([, size]) => ms % size === 0) ?? ["ms", 1];
  return `${ms / size}${unit}`;
}

const shorts: Record<string, string> = { env: "e", connection: "c", db: "d" };
const files = new Set(["filter", "projection", "sort", "pipeline", "args", "params"]);
const flags = new Set(["print", "offline"]);
function help(command: string) {
  const lines: string[] = [];
  const row = (left: string, right: string) => lines.push(`  ${left.padEnd(58)} ${right}`);
  for (const [title, group] of Object.entries(groups)) {
    const shown = group.filter(
      ({ name }) => !command || command === name || name.startsWith(`${command} `)
    );
    if (shown.length && !command) lines.push("", title);
    for (const { name, operands = {}, options = {}, required, help, example } of shown) {
      const usage = [
        name,
        ...Object.values(operands).map((arg) => (arg === "topic" ? "[topic]" : `<${arg}>`)),
        required &&
          (shorts[required]
            ? `-${shorts[required]} <${required}>`
            : `--${required} ${files.has(required) ? "<json>" : "<file>"}`),
        Object.keys(options).length > Number(!!required) && "[options]",
        name === "run" && "[-- <args...>]",
      ];
      row(`runnel ${usage.filter(Boolean).join(" ")}`, help);
      if (!command) continue;
      for (const [key, description] of Object.entries(options)) {
        const short = shorts[key] ? `-${shorts[key]}, ` : "";
        const value = flags.has(key)
          ? ""
          : files.has(key)
            ? ` <json> | --${key}-file <file>`
            : key.endsWith("-file")
              ? " <file>"
              : " <value>";
        row(`  ${short}--${key}${value}`, description);
      }
      if ("topic" in operands) row("  [topic]", topics.join(", "));
      if ("key" in operands)
        for (const [key, { help, accepts }] of Object.entries(settings))
          row(`  ${key}`, `${help}: ${accepts}`);
      lines.push(`  Example   runnel ${name} ${example ?? ""}`.trimEnd(), "");
    }
  }
  if (!lines.length) throw new Usage("Unknown command. Run runnel help.");
  return [
    "Runnel: named database access for agents",
    ...(command ? [""] : []),
    ...lines,
    ...(command ? [] : [""]),
    "Leave out -e, -c or -d when there is only one choice. System databases don't count.",
    "Use - as an input filename to read stdin.",
    "Run runnel help <command> for options, runnel guide for examples, or runnel --version.",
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
    const ms = duration(text);
    if (Number.isNaN(ms)) throw new Usage("Use --timeout with a duration such as 30s, or 0.");
    return ms;
  }
  if (key === "limit" || key === "skip") {
    if (!/^\d+$/.test(text)) throw new Usage(`--${key} requires a nonnegative integer.`);
    return Number(text);
  }
  return text;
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
  const { operands = {}, required } = command;
  if (positionals.length > Object.keys(operands).length) throw new Usage("Unexpected argument.");
  for (const [index, field] of Object.keys(operands).entries())
    if (positionals[index]) input[field] = positionals[index];
  const sources = new Map<string, string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    const { name: key, value: raw, inlineValue } = token;
    if (!Object.hasOwn(options, key))
      throw new Usage(`Unknown option. Run runnel help ${command.name} for usage.`);
    const stem = key.replace(/-file$/, "");
    const field = stem === "timeout" ? "timeoutMs" : stem;
    if (field in input || sources.has(field))
      throw new Usage(
        `Supply ${field in operands ? `<${stem}>` : `--${stem}`} only once, inline or from a file where supported.`
      );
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
  for (const [field, name] of Object.entries(operands))
    if (!(field in input) && !sources.has(field) && field !== "topic")
      throw new Usage(
        `Missing <${name}> argument.${`${field}-file` in options ? ` Or use --${field}-file.` : ""}`
      );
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
  const actions = commands.flatMap((c) =>
    c.name.startsWith(`${name} `) ? c.name.slice(name.length + 1) : []
  );
  const action = actions.length && args[0] && !args[0].startsWith("-") ? args.shift() : undefined;
  const key = action ? `${name} ${action}` : name;
  if (args.includes("--help") || args.includes("-h")) return help(key);
  const command = commands.find((c) => c.name === key);
  if (!command)
    throw new Usage(
      actions.length
        ? `Choose what to do: runnel ${name} ${actions.join(", ")}.`
        : "Unknown command. Run runnel help."
    );
  const input = await parse(command, args, stop < 0 ? undefined : argv.slice(stop + 1));
  return command.run ? command.run(input) : call(command.name as OperationName, input);
}
