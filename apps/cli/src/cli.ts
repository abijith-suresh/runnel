#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { type ParseArgsConfig, parseArgs } from "node:util";
import { agentGuideTopics } from "./agent-help.js";
import type { DaemonResponse } from "./daemon-protocol.js";
import { resultExitCode } from "./error-codes.js";
import type { QueryCommand, QueryValues } from "./query-command.js";
import type { ScriptValues } from "./script-command.js";

const invalidPathMessage = "Runnel configuration paths must be absolute.";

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
type CommandDefinition = {
  usage: string;
  options?: readonly Option[];
  actions?: readonly string[];
  actionOptions?: Readonly<Record<string, readonly Option[]>>;
  operand?: "collection" | "script" | "connection name" | "environment name";
  defaultAction?: boolean;
};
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
const commands: Record<string, CommandDefinition> = {
  help: { usage: "help [<command> [<action>]]" },
  guide: {
    usage: guideUsage,
    actions: agentGuideTopics,
    defaultAction: true,
  },
  skill: {
    usage: "skill [print | path | install | remove | status [--json]]",
    actions: ["print", "path", "install", "remove", "status"],
    defaultAction: true,
    actionOptions: { install: ["json"], remove: ["json"], status: ["json"] },
  },
  update: {
    usage: "update [--channel dev|stable] [--check] [--json]",
    options: ["channel", "check", "json"],
  },
  add: {
    usage: "add <environment> [-c <connection>]",
    options: ["connection"],
    operand: "environment name",
  },
  ls: { usage: "ls [--refresh]", options: ["refresh"] },
  config: { usage: "config" },
  ui: { usage: "ui [--open]", options: ["open"] },
  settings: {
    usage:
      "settings [get | set --idle-timeout-ms <n> --pool-idle-timeout-ms <n> --script-timeout-ms <n> --history-enabled true|false]",
    actions: ["get", "set"],
    defaultAction: true,
    actionOptions: {
      set: ["idle-timeout-ms", "pool-idle-timeout-ms", "script-timeout-ms", "history-enabled"],
    },
  },
  connection: {
    usage: "connection rotate | remove | test | databases <name> -e <environment> [options]",
    options: ["env"],
    actions: ["rotate", "remove", "test", "databases"],
    operand: "connection name",
  },
  environment: {
    usage: "environment remove <name>",
    actions: ["remove"],
    operand: "environment name",
  },
  history: { usage: "history" },
  list: {
    usage: "list [-e <environment>] [-c <connection>] [-d <database>]",
    options: targetOptions,
  },
  describe: {
    usage: "describe <collection> [-e <environment>] [-c <connection>] [-d <database>] [options]",
    options: [...targetOptions, "format"],
    operand: "collection",
  },
  find: {
    usage: "find <collection> [-e <environment>] [-c <connection>] [-d <database>] [options]",
    options: findOptions,
    operand: "collection",
  },
  count: {
    usage: "count <collection> [-e <environment>] [-c <connection>] [-d <database>] [options]",
    options: [...targetOptions, ...filterOptions, "format"],
    operand: "collection",
  },
  aggregate: {
    usage:
      "aggregate <collection> [-e <environment>] [-c <connection>] [-d <database>] (--pipeline <json> | --pipeline-file <file>) [options]",
    options: [...targetOptions, "pipeline", "pipeline-file", "limit", "format"],
    operand: "collection",
  },
  export: {
    usage:
      "export <collection> [-e <environment>] [-c <connection>] [-d <database>] --output <file> [options]",
    options: [...findOptions, "output"],
    operand: "collection",
  },
  run: {
    usage:
      "run <script.mjs> [-e <environment>] [-c <connection>] [-d <database>] [options] [-- <args...>]",
    options: [...targetOptions, "format", "args", "args-file", "timeout"],
    operand: "script",
  },
  server: {
    usage: "server status | reset | stop [--force]",
    actions: ["status", "reset", "stop"],
    actionOptions: { stop: ["force"] },
  },
};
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
  const supported = [...(definition?.options ?? []), ...(actionOptions ?? [])];
  return supported.some((option) => option === key);
}

function commandHelp(command: string, definition: CommandDefinition, action?: string): string {
  const options = ["-h, --help                  Show command help"];
  const supported = [
    ...(definition.options ?? []),
    ...(action === undefined
      ? Object.values(definition.actionOptions ?? {}).flat()
      : (definition.actionOptions?.[action] ?? [])),
  ];
  for (const key of new Set(supported)) options.push(optionHelp[key]);
  if (command === "run")
    options.push("                           For 2m30s use 150s; catalog default is 5m");
  if (command === "connection")
    options.push(
      "rotate                     Replace a credential through a hidden prompt",
      "remove                     Remove a connection and its stored credential",
      "test                       Ping the connection and refresh known databases",
      "databases                  Refresh known databases for this connection"
    );
  if (command === "ui")
    options.push(
      "Print a one-time login link for the local manager.",
      "Browser opening is opt-in. Pairing expires after 60s; sessions after 15m."
    );
  if (command === "settings")
    options.push(
      "Settings are read/written offline. Supply at least one setting for set.",
      "Idle changes apply at next server start; script defaults to the next run without --timeout.",
      "History changes apply to new submissions. Existing history and active work remain intact."
    );
  const details =
    command === "run"
      ? "\nDefault-export an async function receiving { db, args, connect, signal, bson }.\nUse connect({ env, db, connection }) for another named target. Return bounded data under\ndata.value; console output is discarded. Arguments after -- are strings. Pass large\nintegers as strings and construct bson.Long.fromString(args.value) in the script.\nRun runnel guide scripts for examples and cancellation behavior.\n"
      : ["find", "aggregate", "export"].includes(command)
        ? "\nResults are bounded to 1000 documents and 512 KiB. Check data.truncated and\ndata.truncationReason before treating them as complete. Export is not a backup.\n"
        : command === "add"
          ? "\nEnter the connection string at one hidden interactive prompt. Saving is offline.\nThe connection name is primary unless you supply -c.\n"
          : command === "update"
            ? "\nStops the background server, installs the exact release from npm, verifies it and refreshes an installed skill.\nOnly a global npm install can self-update; other installs print the command to run.\n"
            : command === "skill"
              ? "\ninstall installs the bundled skill for coding agents; remove deletes it.\nstatus reports the installed skill against the CLI version and the stored preference.\nprint and path keep working offline.\n"
              : "";
  const usage =
    command === "connection" && action !== undefined
      ? `connection ${action} <name> -e <environment>`
      : definition.usage;
  return `Runnel ${command}\n\nUsage:\n  runnel ${usage}\n\nOptions:\n  ${options.join("\n  ")}\n${details}${definition.options?.includes("db") ? `\n${targetingHelp}\n` : ""}\nOffline agent instructions: runnel guide. Bundled skill: runnel skill path.\n`;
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
  const values = parsed.values as QueryValues &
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

  if (command === "guide" || command === "skill") {
    const skillAction = positionals[1];
    if (
      command === "skill" &&
      (skillAction === "install" || skillAction === "remove" || skillAction === "status")
    ) {
      const [{ catalogDirectory }, skill] = await Promise.all([
        import("./catalog.js"),
        import("./skill.js"),
      ]);
      let directory: string;
      try {
        directory = catalogDirectory();
      } catch {
        if (values.json)
          process.stdout.write(
            `${JSON.stringify({ ok: false, installed: false, skillVersion: null, cliVersion: skill.cliVersion(), upToDate: null, preference: null, agents: [], matchesBundled: false, path: null, code: "CatalogInvalid" })}\n`
          );
        else process.stderr.write(`${invalidPathMessage}\n`);
        return 1;
      }
      if (skillAction === "status") {
        const status = await skill.getSkillStatus(directory);
        if (values.json) {
          process.stdout.write(`${JSON.stringify({ ok: true, ...status })}\n`);
        } else {
          process.stdout.write(
            status.installed
              ? `Runnel agent skill: installed at ${status.path} (skill ${status.skillVersion ?? "unknown"}, CLI ${status.cliVersion})\n`
              : "Runnel agent skill: not installed\n"
          );
          process.stdout.write(
            status.agents.length > 0
              ? `Agents: ${status.agents.join(", ")}\n`
              : "Agents: none recorded. You choose them when you run `runnel skill install`.\n"
          );
          if (status.installed)
            process.stdout.write(
              status.matchesBundled
                ? "Bundled copy: matches this CLI version.\n"
                : "Bundled copy: differs from this CLI version. Run `runnel skill install` to refresh it.\n"
            );
          process.stdout.write(
            status.preference === null
              ? "Preference: none recorded. Run `runnel skill install` to install it.\n"
              : `Preference: ${status.preference.choice} (CLI ${status.preference.version}, ${status.preference.at})\n`
          );
          if (status.installed && status.upToDate === false)
            process.stdout.write(
              `Installed skill version differs from the CLI. Run \`runnel skill install\` to refresh it.\n`
            );
        }
        return 0;
      }
      const outcome =
        skillAction === "install"
          ? await skill.installSkill({ directory, json: values.json })
          : await skill.removeSkill({ directory, json: values.json });
      if (!outcome.ok) {
        if (values.json)
          process.stdout.write(
            `${JSON.stringify({ ok: false, installed: outcome.installed, version: outcome.version, agents: outcome.agents, code: skillAction === "install" ? "skill-install-failed" : "skill-remove-failed" })}\n`
          );
        else
          process.stderr.write(
            skillAction === "install"
              ? "Cannot install the runnel agent skill. Check that npx is available and you are online, then run `runnel skill install` again.\n"
              : "Cannot remove the runnel agent skill. Run `runnel skill remove` again.\n"
          );
        return 1;
      }
      if (values.json)
        process.stdout.write(
          `${JSON.stringify({ ok: true, installed: outcome.installed, version: outcome.version, agents: outcome.agents })}\n`
        );
      else if (skillAction === "install")
        process.stdout.write(`Installed the runnel agent skill (CLI ${outcome.version}).\n`);
      else process.stdout.write("Removed the runnel agent skill.\n");
      return 0;
    }
    try {
      const { getAgentGuide, getAgentSkillPath, readAgentSkill } = await import("./agent-help.js");
      process.stdout.write(
        command === "guide"
          ? getAgentGuide(positionals[1])
          : positionals[1] === "path"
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
  if (command === "update") {
    const [{ catalogDirectory }, { runUpdate }, skill] = await Promise.all([
      import("./catalog.js"),
      import("./update.js"),
      import("./skill.js"),
    ]);
    const channel =
      values.channel === "dev" || values.channel === "stable" ? values.channel : undefined;
    let directory: string;
    try {
      directory = catalogDirectory();
    } catch {
      const inferred = channel ?? (skill.cliVersion().includes("-dev.") ? "dev" : "stable");
      if (values.json)
        process.stdout.write(
          `${JSON.stringify({ ok: false, channel: inferred, from: skill.cliVersion(), to: null, updated: false, skillRefreshed: false, code: "CatalogInvalid" })}\n`
        );
      else process.stderr.write(`${invalidPathMessage}\n`);
      return 1;
    }
    const { result, exitCode } = await runUpdate({
      directory,
      ...(channel === undefined ? {} : { channel }),
      explicitChannel: channel !== undefined,
      check: values.check,
      json: values.json,
    });
    if (values.json) process.stdout.write(`${JSON.stringify(result)}\n`);
    return exitCode;
  }
  if (command === "ui") {
    const { catalogDirectory } = await import("./catalog.js");
    const { runManager } = await import("./ui.js");
    let directory: string;
    try {
      directory = catalogDirectory();
    } catch {
      process.stderr.write(`${invalidPathMessage}\n`);
      return 1;
    }
    return runManager(directory, values.open);
  }
  if (command === "settings" || command === "config") {
    const [Effect, Result, { catalogDirectory }, settings] = await Promise.all([
      import("effect/Effect"),
      import("effect/Result"),
      import("./catalog.js"),
      import("./settings.js"),
    ]);
    const parsedSetting = (value: string | undefined): unknown =>
      value === undefined ? undefined : /^\d+$/.test(value) ? Number(value) : value;
    const history = values["history-enabled"];
    const patch = {
      ...(values["pool-idle-timeout-ms"] === undefined
        ? {}
        : { poolIdleTimeoutMs: parsedSetting(values["pool-idle-timeout-ms"]) }),
      ...(values["idle-timeout-ms"] === undefined
        ? {}
        : { idleTimeoutMs: parsedSetting(values["idle-timeout-ms"]) }),
      ...(values["script-timeout-ms"] === undefined
        ? {}
        : { scriptTimeoutMs: parsedSetting(values["script-timeout-ms"]) }),
      ...(history === undefined
        ? {}
        : { historyEnabled: history === "true" ? true : history === "false" ? false : history }),
    };
    const result = await Effect.runPromise(
      Effect.try({
        try: () => catalogDirectory(),
        catch: () => ({
          code: "CatalogInvalid",
          message: invalidPathMessage,
        }),
      }).pipe(
        Effect.flatMap((directory) =>
          command === "config"
            ? settings.getConfiguration(directory)
            : positionals[1] === "set"
              ? settings.setSettings(directory, patch)
              : settings.getSettings(directory)
        ),
        Effect.result
      )
    );
    process.stdout.write(
      `${JSON.stringify(
        Result.isFailure(result)
          ? { ok: false, error: result.failure }
          : { ok: true, data: result.success }
      )}\n`
    );
    return Result.isFailure(result) ? 1 : 0;
  }
  if (
    command === "connection" ||
    command === "environment" ||
    command === "add" ||
    command === "ls"
  ) {
    const { catalogDirectory } = await import("./catalog.js");
    let result:
      | import("./management.js").ManagementResult<unknown>
      | Awaited<ReturnType<typeof import("./discovery.js").listCatalog>>;
    try {
      const directory = catalogDirectory();
      if (command === "ls") {
        const { listCatalog } = await import("./discovery.js");
        result = await listCatalog(directory, values.refresh);
      } else if (command === "add") {
        const { addConnection } = await import("./registration.js");
        result = await addConnection(directory, positionals[1] ?? "", values.connection);
      } else {
        const management = await import("./management.js");
        const name = positionals[2] ?? "";
        if (command === "environment") {
          result = await management.removeEnvironment(directory, name);
        } else if (values.env === undefined) {
          result = {
            ok: false,
            error: {
              code: "EnvironmentRequired",
              message: "Specify an environment with -e or --env.",
            },
          };
        } else {
          const input = { env: values.env, connection: name };
          switch (positionals[1]) {
            case "rotate":
              result = await management.rotateConnection(directory, input);
              break;
            case "test":
            case "databases":
              result = await management.inspectConnection(
                directory,
                input,
                positionals[1] === "databases"
              );
              break;
            default:
              result = await management.removeConnection(directory, input);
          }
        }
      }
    } catch {
      result = {
        ok: false,
        error: { code: "CatalogInvalid", message: "Cannot complete the catalog operation." },
      };
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.ok && "warning" in result && result.warning)
      process.stderr.write(`${result.warning.message}\n`);
    return resultExitCode(result);
  }
  if (command === "run") {
    const controller = new AbortController();
    let interrupted: number | undefined;
    const interrupt = () => {
      interrupted = 130;
      controller.abort();
    };
    const terminate = () => {
      interrupted = 143;
      controller.abort();
    };
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", terminate);
    try {
      const [{ catalogDirectory }, { runScriptCommand }] = await Promise.all([
        import("./catalog.js"),
        import("./script-command.js"),
      ]);
      let result: DaemonResponse;
      try {
        result = await runScriptCommand(
          catalogDirectory(),
          positionals[1] ?? "",
          { ...values, ...(scriptArgs?.length ? { positionalArgs: scriptArgs } : {}) },
          controller.signal
        );
      } catch {
        result = {
          ok: false,
          error: {
            code: "CatalogInvalid",
            message: invalidPathMessage,
          },
        };
      }
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if ("warning" in result && result.warning === "HistoryUnavailable")
        process.stderr.write("Cannot save local operation history.\n");
      return interrupted ?? resultExitCode(result);
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
    }
  }
  if (command === "history") {
    const [{ catalogDirectory }, { readHistory, historyMaximumEntries, historyMaximumBytes }] =
      await Promise.all([import("./catalog.js"), import("./history.js")]);
    let directory: string;
    try {
      directory = catalogDirectory();
    } catch {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: { code: "CatalogInvalid", message: invalidPathMessage } })}\n`
      );
      return 1;
    }
    try {
      const entries = await readHistory(directory);
      process.stdout.write(
        `${JSON.stringify({ ok: true, data: { entries, limits: { entries: historyMaximumEntries, bytes: historyMaximumBytes } } })}\n`
      );
      return 0;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: { code: "HistoryUnavailable", message: "Cannot read private Runnel operation history. Check its path, permissions, and format." } })}\n`
      );
      return 1;
    }
  }
  if (command === "list" || command === "server" || definition?.operand === "collection") {
    const [{ catalogDirectory }, { daemonCommand, executeWithDaemon }] = await Promise.all([
      import("./catalog.js"),
      import("./daemon-client.js"),
    ]);
    let result: DaemonResponse | import("./export-command.js").ExportResponse;
    try {
      if (command === "server") {
        result = await daemonCommand(
          catalogDirectory(),
          positionals[1] as "status" | "reset" | "stop",
          values.force
        );
      } else {
        const directory = catalogDirectory();
        if (command === "export") {
          const { runExportCommand } = await import("./export-command.js");
          result = await runExportCommand(directory, positionals[1] ?? "", values);
        } else if (command === "list") {
          const { checkTarget } = await import("./targets.js");
          result =
            (await checkTarget(directory, values)) ??
            (await executeWithDaemon(directory, {
              operation: "list",
              ...(values.env === undefined ? {} : { env: values.env }),
              ...(values.db === undefined ? {} : { db: values.db }),
              ...(values.connection === undefined ? {} : { connection: values.connection }),
            }));
        } else {
          const { runQueryCommand } = await import("./query-command.js");
          result = await runQueryCommand(
            directory,
            command as QueryCommand,
            positionals[1] ?? "",
            values
          );
        }
      }
    } catch {
      result = {
        ok: false,
        error: { code: "CatalogInvalid", message: invalidPathMessage },
      };
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if ("warning" in result && result.warning === "HistoryUnavailable")
      process.stderr.write("Cannot save local operation history.\n");
    return resultExitCode(result);
  }
  try {
    const manifest: { version?: unknown } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8")
    );
    if (typeof manifest.version !== "string" || !manifest.version) {
      throw new Error("Missing package version");
    }
    process.stdout.write(`${manifest.version}\n`);
    return 0;
  } catch {
    process.stderr.write("Cannot read Runnel package version.\n");
    return 1;
  }
}

/**
 * First-run skill prompt, after a successful command only. The gate inside
 * `maybePromptForSkillInstall` excludes non-TTY streams, CI, `--json`, help,
 * version, `skill …`, `update` and internal entry points; prompting never
 * changes the finished command's exit code.
 */
async function main(): Promise<number> {
  const status = await runCommand();
  if (status === 0) {
    try {
      const [{ catalogDirectory }, { maybePromptForSkillInstall }] = await Promise.all([
        import("./catalog.js"),
        import("./skill.js"),
      ]);
      await maybePromptForSkillInstall(catalogDirectory());
    } catch {
      // A missing or invalid config path, or a failed prompt, is silent here.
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
