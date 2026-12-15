#!/usr/bin/env node

import { type ParseArgsConfig, parseArgs } from "node:util";
import { agentGuideTopics } from "./agent-help.js";
import { catalogDirectory, invalidPathMessage, packageVersion } from "./paths.js";
import type { QueryCommand, QueryValues } from "./query-command.js";
import type { ScriptValues } from "./script-command.js";

const targetingHelp =
  "Omit -e, -c or -d only when there is exactly one choice at that level, counting only cached non-system databases for -d.";
const guideUsage = `guide [${agentGuideTopics.join(" | ")}]`;
const help = `Runnel

Named database access for agents.

Usage:
  runnel [--help | --version]
  runnel help [<command> [<action>]]
  runnel ${guideUsage}
  runnel skill [print | path | install | remove | status [--json]]
  runnel update [--channel dev|stable] [--check] [--json]
  runnel add <environment> [-c <connection>]
  runnel ls [--refresh]
  runnel config
  runnel ui [--open]
  runnel settings [get | set --idle-timeout-ms <n> --pool-idle-timeout-ms <n> --script-timeout-ms <n> --history-enabled true|false]
  runnel connection rotate | remove | test | databases <name> -e <environment>
  runnel environment remove <name>
  runnel history
  runnel list [-e <environment>] [-c <connection>] [-d <database>]
  runnel describe <collection> [-e <environment>] [-c <connection>] [-d <database>]
  runnel find <collection> [-e <environment>] [-c <connection>] [-d <database>] [--filter <json> | --filter-file <file>] [options]
  runnel count <collection> [-e <environment>] [-c <connection>] [-d <database>] [--filter <json> | --filter-file <file>]
  runnel aggregate <collection> [-e <environment>] [-c <connection>] [-d <database>] (--pipeline <json> | --pipeline-file <file>) [options]
  runnel run <script.mjs> [-e <environment>] [-c <connection>] [-d <database>] [options] [-- <args...>]
  runnel export <collection> --output <file> [-h | --help]
    [-e <environment> | --env <environment>] [-d <database> | --db <database>]
    [-c <connection> | --connection <connection>]
    [--filter <json> | --filter-file <file>] [--sort <json> | --sort-file <file>]
    [--projection <json> | --projection-file <file>]
    [--limit <n>] [--skip <n>] [--format <ejson|json>]
  runnel server status | reset | stop [--force]

Options:
  -h, --help     Show this help
  -v, --version  Print the package version
  -e, --env      Select an environment
  -d, --db       Database name
  -c, --connection  Select a connection

${targetingHelp}

Query options:
  --filter, --filter-file          JSON/EJSON filter; file - reads stdin
  --projection, --projection-file  Find/export projection
  --sort, --sort-file              Find/export sort object with 1/-1 directions
  --pipeline, --pipeline-file      Aggregate pipeline; file - reads stdin
  --limit                         Find/aggregate/export result cap, default 100, maximum 1000
  --skip                          Find/export offset, default 0
  --format                        ejson (default) or relaxed json
  --output                        Export destination; must be a new file

Script options:
  -- <args...>        Pass arguments as an array of strings
  --args, --args-file  Plain JSON arguments; file - reads stdin, default {}
  --timeout           Integer with one unit: 1500ms, 30s, 5m or 1h; 0 disables it

Run runnel help <command> or runnel <command> --help for command-specific options.
Run runnel guide for agent instructions, or runnel skill install to install the bundled skill for coding agents.

Scripts stay attached. Interrupting the CLI stops active script work without replay.
Exports save bounded JSON/EJSON arrays to new files with --output.
`;

const optionHelp = {
  force: "--force                   Terminate an unresponsive server",
  open: "--open                    Explicitly open the browser pairing link",
  env: "-e, --env <environment>      Environment name",
  db: "-d, --db <database>          Database name",
  filter: "--filter <json>              JSON/EJSON filter",
  "filter-file": "--filter-file <file>         Filter file; - reads stdin",
  projection: "--projection <json>          JSON/EJSON projection",
  "projection-file": "--projection-file <file>     Projection file; - reads stdin",
  sort: "--sort <json>                Sort object with 1/-1 directions",
  "sort-file": "--sort-file <file>           Sort file; - reads stdin",
  pipeline: "--pipeline <json>            JSON/EJSON pipeline array; may write data",
  "pipeline-file": "--pipeline-file <file>       Pipeline file; - reads stdin",
  limit: "--limit <n>                  Result cap, default 100, maximum 1000",
  skip: "--skip <n>                   Offset, default 0, maximum 2147483647",
  format: "--format ejson | json        Canonical EJSON by default; json rejects unsafe Int64",
  output: "--output <file>             New JSON/EJSON file; never replaces an existing destination",
  args: "--args <json>               Plain JSON arguments, default {}",
  "args-file": "--args-file <file>          Arguments file; - reads stdin",
  timeout: "--timeout <duration>        One integer/unit: 1500ms, 30s, 5m, 1h; 0 disables it",
  connection: "-c, --connection <name>      Select a connection",
  refresh: "--refresh                   Update known databases through the database server",
  "pool-idle-timeout-ms":
    "--pool-idle-timeout-ms <n>   Close idle pools after n milliseconds; 0 disables",
  "idle-timeout-ms":
    "--idle-timeout-ms <n>      Integer milliseconds 0-2147483647; 0 disables idle expiry",
  "script-timeout-ms":
    "--script-timeout-ms <n>    Integer milliseconds 0-2147483547; 0 disables the deadline",
  "history-enabled":
    "--history-enabled true|false  Enable or disable history for newly submitted work",
  channel: "--channel dev|stable       Update channel (default follows the installed version)",
  check: "--check                    Report the available update without installing it",
  json: "--json                     Print one JSON result object",
} as const;
type Option = keyof typeof optionHelp;

const options: NonNullable<ParseArgsConfig["options"]> = {
  ...Object.fromEntries(Object.keys(optionHelp).map((key) => [key, { type: "string" as const }])),
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  env: { type: "string", short: "e" },
  db: { type: "string", short: "d" },
  connection: { type: "string", short: "c" },
  refresh: { type: "boolean" },
  open: { type: "boolean" },
  force: { type: "boolean" },
  check: { type: "boolean" },
  json: { type: "boolean" },
} as const;

type Values = QueryValues &
  ScriptValues & {
    help?: boolean;
    version?: boolean;
    output?: string;
    connection?: string;
    refresh?: boolean;
    open?: boolean;
    force?: boolean;
    channel?: string;
    check?: boolean;
    json?: boolean;
    "idle-timeout-ms"?: string;
    "pool-idle-timeout-ms"?: string;
    "script-timeout-ms"?: string;
    "history-enabled"?: string;
  };

interface Invocation {
  command: string;
  action: string | undefined;
  operand: string;
  values: Values;
  scriptArgs: string[] | undefined;
}

interface CommandDefinition {
  usage: string;
  options?: readonly Option[];
  actions?: readonly string[];
  actionOptions?: Readonly<Record<string, readonly Option[]>>;
  operand?: "collection" | "script" | "connection name" | "environment name";
  defaultAction?: boolean;
  /** Extra lines after the option list in `runnel help <command>`. */
  notes?: readonly string[];
  /** A paragraph after the options in `runnel help <command>`. */
  details?: string;
  /** Absent only for `help`, which always prints help. */
  run?: (invocation: Invocation) => Promise<number>;
}

type JsonResult = { ok: boolean; warning?: unknown };

/** Print one JSON result and any warning, and return the exit status. */
function respond(result: JsonResult): number {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.warning === "HistoryUnavailable")
    process.stderr.write("Cannot save local operation history.\n");
  else if (typeof result.warning === "object" && result.warning !== null)
    process.stderr.write(`${(result.warning as { message: string }).message}\n`);
  return result.ok ? 0 : 1;
}

const failed = (code: string, message: string) => ({ ok: false, error: { code, message } });

/**
 * Run a command that prints one JSON result. Any failure, including an invalid configuration
 * path, becomes `fallback`, so neither paths nor values reach the output.
 */
async function respondIn(
  run: (directory: string) => Promise<JsonResult>,
  fallback: JsonResult = failed("CatalogInvalid", invalidPathMessage)
): Promise<number> {
  let result: JsonResult;
  try {
    result = await run(catalogDirectory());
  } catch {
    result = fallback;
  }
  return respond(result);
}

const targetOptions = ["env", "db", "connection"] as const;
const filterOptions = ["filter", "filter-file"] as const;
const findOptions = [
  ...targetOptions,
  ...filterOptions,
  "projection",
  "projection-file",
  "sort",
  "sort-file",
  "limit",
  "skip",
  "format",
] as const;
const boundedResults =
  "Results are bounded to 1000 documents and 512 KiB. Check data.truncated and\ndata.truncationReason before treating them as complete. Export is not a backup.";

async function query({ command, operand, values }: Invocation): Promise<number> {
  const { runQueryCommand } = await import("./query-command.js");
  return respondIn((directory) =>
    runQueryCommand(directory, command as QueryCommand, operand, values)
  );
}

async function offlineHelp({ command, action }: Invocation): Promise<number> {
  try {
    const { getAgentGuide, getAgentSkillPath, readAgentSkill } = await import("./agent-help.js");
    process.stdout.write(
      command === "guide"
        ? getAgentGuide(action)
        : action === "path"
          ? `${getAgentSkillPath()}\n`
          : readAgentSkill()
    );
    return 0;
  } catch (error) {
    process.stderr.write(
      error instanceof RangeError
        ? `${error.message}\n`
        : "Cannot read the bundled agent guide. Reinstall the CLI.\n"
    );
    return 1;
  }
}

async function settingsCommand({ command, action, values }: Invocation): Promise<number> {
  const [Effect, Result, settings] = await Promise.all([
    import("effect/Effect"),
    import("effect/Result"),
    import("./settings.js"),
  ]);
  const number = (value: string | undefined): unknown =>
    value !== undefined && /^\d+$/.test(value) ? Number(value) : value;
  const history = values["history-enabled"];
  const patch = Object.fromEntries(
    Object.entries({
      poolIdleTimeoutMs: number(values["pool-idle-timeout-ms"]),
      idleTimeoutMs: number(values["idle-timeout-ms"]),
      scriptTimeoutMs: number(values["script-timeout-ms"]),
      historyEnabled: history === "true" ? true : history === "false" ? false : history,
    }).filter(([, value]) => value !== undefined)
  );
  return respondIn(async (directory) => {
    const result = await Effect.runPromise(
      Effect.result(
        command === "config"
          ? settings.getConfiguration(directory)
          : action === "set"
            ? settings.setSettings(directory, patch)
            : settings.getSettings(directory)
      )
    );
    return Result.isFailure(result)
      ? { ok: false, error: result.failure }
      : { ok: true, data: result.success };
  });
}

async function connectionCommand({ action, operand, values }: Invocation): Promise<number> {
  const management = await import("./management.js");
  return respondIn(
    async (directory) => {
      if (values.env === undefined)
        return failed("EnvironmentRequired", "Specify an environment with -e or --env.");
      const target = { env: values.env, connection: operand };
      if (action === "rotate") return management.rotateConnection(directory, target);
      if (action === "remove") return management.removeConnection(directory, target);
      return management.inspectConnection(directory, target, action === "databases");
    },
    failed("CatalogInvalid", "Cannot complete the catalog operation.")
  );
}

/** Attached scripts stop with the CLI: SIGINT exits 130 and SIGTERM 143 after cancelling. */
async function runScript({ operand, values, scriptArgs }: Invocation): Promise<number> {
  const controller = new AbortController();
  let interrupted: number | undefined;
  const interrupt = (status: number) => () => {
    interrupted = status;
    controller.abort();
  };
  const onInterrupt = interrupt(130);
  const onTerminate = interrupt(143);
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onTerminate);
  try {
    const { runScriptCommand } = await import("./script-command.js");
    const status = await respondIn((directory) =>
      runScriptCommand(
        directory,
        operand,
        { ...values, ...(scriptArgs?.length ? { positionalArgs: scriptArgs } : {}) },
        controller.signal
      )
    );
    return interrupted ?? status;
  } finally {
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
  }
}

const commands: Record<string, CommandDefinition> = {
  help: { usage: "help [<command> [<action>]]" },
  guide: {
    usage: guideUsage,
    actions: agentGuideTopics,
    defaultAction: true,
    run: offlineHelp,
  },
  skill: {
    usage: "skill [print | path | install | remove | status [--json]]",
    actions: ["print", "path", "install", "remove", "status"],
    defaultAction: true,
    actionOptions: { install: ["json"], remove: ["json"], status: ["json"] },
    details:
      "install installs the bundled skill for coding agents; remove deletes it.\nstatus reports the installed skill against the CLI version and the stored preference.\nprint and path keep working offline.",
    run: async (invocation) => {
      const { action, values } = invocation;
      if (action !== "install" && action !== "remove" && action !== "status")
        return offlineHelp(invocation);
      const { cliVersion, skillCommand } = await import("./skill.js");
      let directory: string;
      try {
        directory = catalogDirectory();
      } catch {
        if (values.json)
          process.stdout.write(
            `${JSON.stringify({ ok: false, installed: false, skillVersion: null, cliVersion: cliVersion(), upToDate: null, preference: null, agents: [], matchesBundled: false, path: null, code: "CatalogInvalid" })}\n`
          );
        else process.stderr.write(`${invalidPathMessage}\n`);
        return 1;
      }
      return skillCommand(action, directory, values.json ?? false);
    },
  },
  update: {
    usage: "update [--channel dev|stable] [--check] [--json]",
    options: ["channel", "check", "json"],
    details:
      "Stops the background server, installs the exact release from npm, verifies it and refreshes an installed skill.\nOnly a global npm install can self-update; other installs print the command to run.",
    run: async ({ values }) => {
      const { updateCommand } = await import("./update.js");
      return updateCommand({
        channel:
          values.channel === "dev" || values.channel === "stable" ? values.channel : undefined,
        check: values.check,
        json: values.json,
      });
    },
  },
  add: {
    usage: "add <environment> [-c <connection>]",
    options: ["connection"],
    operand: "environment name",
    details:
      "Enter the connection string at one hidden interactive prompt. Saving is offline.\nThe connection name is primary unless you supply -c.",
    run: async ({ operand, values }) => {
      const { addConnection } = await import("./registration.js");
      return respondIn(
        (directory) => addConnection(directory, operand, values.connection),
        failed("CatalogInvalid", "Cannot complete the catalog operation.")
      );
    },
  },
  ls: {
    usage: "ls [--refresh]",
    options: ["refresh"],
    run: async ({ values }) => {
      const { listCatalog } = await import("./discovery.js");
      return respondIn(
        (directory) => listCatalog(directory, values.refresh),
        failed("CatalogInvalid", "Cannot complete the catalog operation.")
      );
    },
  },
  config: { usage: "config", run: settingsCommand },
  ui: {
    usage: "ui [--open]",
    options: ["open"],
    notes: [
      "Print a one-time login link for the local manager.",
      "Browser opening is opt-in. Pairing expires after 60s; sessions after 15m.",
    ],
    run: async ({ values }) => {
      const { runManager } = await import("./ui.js");
      let directory: string;
      try {
        directory = catalogDirectory();
      } catch {
        process.stderr.write(`${invalidPathMessage}\n`);
        return 1;
      }
      return runManager(directory, values.open);
    },
  },
  settings: {
    usage:
      "settings [get | set --idle-timeout-ms <n> --pool-idle-timeout-ms <n> --script-timeout-ms <n> --history-enabled true|false]",
    actions: ["get", "set"],
    defaultAction: true,
    actionOptions: {
      set: ["idle-timeout-ms", "pool-idle-timeout-ms", "script-timeout-ms", "history-enabled"],
    },
    notes: [
      "Settings are read/written offline. Supply at least one setting for set.",
      "Idle changes apply at next server start; script defaults to the next run without --timeout.",
      "History changes apply to new submissions. Existing history and active work remain intact.",
    ],
    run: settingsCommand,
  },
  connection: {
    usage: "connection rotate | remove | test | databases <name> -e <environment> [options]",
    options: ["env"],
    actions: ["rotate", "remove", "test", "databases"],
    operand: "connection name",
    notes: [
      "rotate                     Replace a credential through a hidden prompt",
      "remove                     Remove a connection and its stored credential",
      "test                       Ping the connection and refresh known databases",
      "databases                  Refresh known databases for this connection",
    ],
    run: connectionCommand,
  },
  environment: {
    usage: "environment remove <name>",
    actions: ["remove"],
    operand: "environment name",
    run: async ({ operand }) => {
      const { removeEnvironment } = await import("./management.js");
      return respondIn(
        (directory) => removeEnvironment(directory, operand),
        failed("CatalogInvalid", "Cannot complete the catalog operation.")
      );
    },
  },
  history: {
    usage: "history",
    run: async () => {
      const { readHistory, historyMaximumEntries, historyMaximumBytes } = await import(
        "./history.js"
      );
      let directory: string;
      try {
        directory = catalogDirectory();
      } catch {
        return respond(failed("CatalogInvalid", invalidPathMessage));
      }
      return respondIn(
        async () => ({
          ok: true,
          data: {
            entries: await readHistory(directory),
            limits: { entries: historyMaximumEntries, bytes: historyMaximumBytes },
          },
        }),
        failed(
          "HistoryUnavailable",
          "Cannot read private Runnel operation history. Check its path, permissions, and format."
        )
      );
    },
  },
  list: {
    usage: "list [-e <environment>] [-c <connection>] [-d <database>]",
    options: targetOptions,
    run: async ({ values }) => {
      const [{ checkTarget }, { executeWithDaemon }] = await Promise.all([
        import("./targets.js"),
        import("./daemon-client.js"),
      ]);
      return respondIn(
        async (directory) =>
          (await checkTarget(directory, values)) ??
          executeWithDaemon(directory, {
            operation: "list",
            ...(values.env === undefined ? {} : { env: values.env }),
            ...(values.db === undefined ? {} : { db: values.db }),
            ...(values.connection === undefined ? {} : { connection: values.connection }),
          })
      );
    },
  },
  describe: {
    usage: "describe <collection> [-e <environment>] [-c <connection>] [-d <database>] [options]",
    options: [...targetOptions, "format"],
    operand: "collection",
    run: query,
  },
  find: {
    usage: "find <collection> [-e <environment>] [-c <connection>] [-d <database>] [options]",
    options: findOptions,
    operand: "collection",
    details: boundedResults,
    run: query,
  },
  count: {
    usage: "count <collection> [-e <environment>] [-c <connection>] [-d <database>] [options]",
    options: [...targetOptions, ...filterOptions, "format"],
    operand: "collection",
    run: query,
  },
  aggregate: {
    usage:
      "aggregate <collection> [-e <environment>] [-c <connection>] [-d <database>] (--pipeline <json> | --pipeline-file <file>) [options]",
    options: [...targetOptions, "pipeline", "pipeline-file", "limit", "format"],
    operand: "collection",
    details: boundedResults,
    run: query,
  },
  export: {
    usage:
      "export <collection> [-e <environment>] [-c <connection>] [-d <database>] --output <file> [options]",
    options: [...findOptions, "output"],
    operand: "collection",
    details: boundedResults,
    run: async ({ operand, values }) => {
      const { runExportCommand } = await import("./export-command.js");
      return respondIn((directory) => runExportCommand(directory, operand, values));
    },
  },
  run: {
    usage:
      "run <script.mjs> [-e <environment>] [-c <connection>] [-d <database>] [options] [-- <args...>]",
    options: [...targetOptions, "format", "args", "args-file", "timeout"],
    operand: "script",
    notes: ["                           For 2m30s use 150s; catalog default is 5m"],
    details:
      "Default-export an async function receiving { db, args, connect, signal, bson }.\nUse connect({ env, db, connection }) for another named target. Return bounded data under\ndata.value; console output is discarded. Arguments after -- are strings. Pass large\nintegers as strings and construct bson.Long.fromString(args.value) in the script.\nRun runnel guide scripts for examples and cancellation behavior.",
    run: runScript,
  },
  server: {
    usage: "server status | reset | stop [--force]",
    actions: ["status", "reset", "stop"],
    actionOptions: { stop: ["force"] },
    run: async ({ action, values }) => {
      const { daemonCommand } = await import("./daemon-client.js");
      return respondIn((directory) =>
        daemonCommand(directory, action as "status" | "reset" | "stop", values.force)
      );
    },
  },
};

function supportsOption(
  definition: CommandDefinition | undefined,
  action: string | undefined,
  key: string
) {
  if (key === "help") return true;
  if (key === "version") return definition === undefined;
  const byAction = definition?.actionOptions;
  const actionOptions =
    action !== undefined && byAction !== undefined && Object.hasOwn(byAction, action)
      ? byAction[action]
      : undefined;
  return [...(definition?.options ?? []), ...(actionOptions ?? [])].some(
    (option) => option === key
  );
}

function commandHelp(command: string, definition: CommandDefinition, action?: string): string {
  const supported = [
    ...(definition.options ?? []),
    ...(action === undefined
      ? Object.values(definition.actionOptions ?? {}).flat()
      : (definition.actionOptions?.[action] ?? [])),
  ];
  const lines = [
    "-h, --help                  Show command help",
    ...[...new Set(supported)].map((key) => optionHelp[key]),
    ...(definition.notes ?? []),
  ];
  const usage =
    command === "connection" && action !== undefined
      ? `connection ${action} <name> -e <environment>`
      : definition.usage;
  const details = definition.details === undefined ? "" : `\n${definition.details}\n`;
  const targeting = definition.options?.includes("db") ? `\n${targetingHelp}\n` : "";
  return `Runnel ${command}\n\nUsage:\n  runnel ${usage}\n\nOptions:\n  ${lines.join("\n  ")}\n${details}${targeting}\nOffline agent instructions: runnel guide. Bundled skill: runnel skill path.\n`;
}

async function runCommand(): Promise<number> {
  // Tokenize without Node's diagnostics: they can include arbitrary argument values.
  // Validate every token, including repeated options, before importing runtime modules.
  const parsed = parseArgs({ options, strict: false, allowPositionals: true, tokens: true });
  const helpCommand = parsed.positionals[0] === "help";
  const positionals = helpCommand ? parsed.positionals.slice(1) : parsed.positionals;
  const terminator = parsed.tokens.find((token) => token.kind === "option-terminator");
  const scriptEntry = parsed.tokens.filter((token) => token.kind === "positional")[1];
  const scriptArgs =
    !helpCommand &&
    positionals[0] === "run" &&
    terminator &&
    scriptEntry &&
    scriptEntry.index < terminator.index
      ? process.argv.slice(terminator.index + 3)
      : undefined;
  if (scriptArgs?.length) positionals.length -= scriptArgs.length;
  const command = positionals[0];
  const definition =
    command !== undefined && Object.hasOwn(commands, command) ? commands[command] : undefined;
  const fail = (message: string): number => {
    const target = definition ? `help ${command}` : "help";
    process.stderr.write(`${message} Run runnel ${target} for usage.\n`);
    return 1;
  };
  if (command !== undefined && !definition) return fail("Unknown command.");
  for (const token of parsed.tokens) {
    if (token.kind !== "option") continue;
    const key = token.name;
    const option = Object.hasOwn(options, key) ? options[key] : undefined;
    if (option === undefined) return fail("Unknown option.");
    // Only fixed, known option names may appear in diagnostics.
    if (
      option.type === "string" &&
      (token.value === undefined ||
        (!token.inlineValue && token.value.startsWith("-") && token.value !== "-"))
    )
      return fail(
        `Missing value for --${key}. Use --${key}=<value> for values starting with a dash.`
      );
    if (option.type === "boolean" && token.value !== undefined)
      return fail(`Option --${key} does not take a value.`);
    if ((helpCommand && key !== "help") || !supportsOption(definition, positionals[1], key))
      return fail(`Unsupported option --${key} for this command or action.`);
  }
  const values = parsed.values as Values;
  const wantsHelp = helpCommand || values.help;
  const choices = definition?.actions;
  if (choices !== undefined) {
    const action = positionals[1];
    if (action !== undefined && !choices.includes(action))
      return fail(
        `Invalid ${command} ${command === "guide" ? "topic" : "action"}. Choose ${choices.join(", ")}.`
      );
    if (!wantsHelp && action === undefined && !definition?.defaultAction)
      return fail(`Missing ${command} action. Choose ${choices.join(", ")}.`);
  }
  if (
    command === "update" &&
    values.channel !== undefined &&
    values.channel !== "dev" &&
    values.channel !== "stable"
  )
    return fail("Invalid update channel. Choose dev or stable.");
  const maximum =
    definition === undefined
      ? 0
      : 1 +
        Number(choices !== undefined) +
        Number(!helpCommand && definition.operand !== undefined);
  if (positionals.length > maximum) return fail("Unexpected operand.");
  if (!wantsHelp && definition?.operand !== undefined && positionals.length < maximum)
    return fail(`Missing ${definition.operand} operand.`);
  if (wantsHelp || (positionals.length === 0 && !values.version)) {
    process.stdout.write(
      command === undefined || definition === undefined
        ? help
        : commandHelp(command, definition, positionals[1])
    );
    return 0;
  }
  if (command === undefined || definition?.run === undefined) {
    try {
      process.stdout.write(`${packageVersion()}\n`);
      return 0;
    } catch {
      process.stderr.write("Cannot read Runnel package version.\n");
      return 1;
    }
  }
  const action = choices === undefined ? undefined : positionals[1];
  return definition.run({
    command,
    action,
    operand: positionals[choices === undefined ? 1 : 2] ?? "",
    values,
    scriptArgs,
  });
}

/** After a successful command, a person at a terminal may be offered the agent skill once. */
async function main(): Promise<number> {
  const status = await runCommand();
  if (status === 0 && process.stdin.isTTY && process.stdout.isTTY) {
    try {
      const { maybePromptForSkillInstall } = await import("./skill.js");
      await maybePromptForSkillInstall(catalogDirectory());
    } catch {
      // An invalid configuration path skips the prompt; the command already succeeded.
    }
  }
  return status;
}

function handleOutputError(error: NodeJS.ErrnoException): never {
  // Exiting the CLI closes its request socket, which the detached server already handles.
  if (error.code === "EPIPE") process.exit(0);
  throw error;
}

process.stdout.on("error", handleOutputError);
process.stderr.on("error", handleOutputError);

main()
  .then((status) => {
    process.exitCode = status;
  })
  .catch(() => {
    process.stderr.write("Cannot complete the Runnel command.\n");
    process.exitCode = 1;
  });
