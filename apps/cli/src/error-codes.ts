const diagnostic = (message: string) => ({ message, exitCode: 1 });

/** Default diagnostics and CLI exit status for application error and warning codes. */
export const errorRegistry = {
  AuthenticationFailed: diagnostic("The database rejected the configured credentials."),
  Busy: diagnostic("The manager is busy. Refresh before making another change."),
  CatalogBusy: diagnostic("Another process is updating the catalog. Refresh before trying again."),
  CatalogChanged: diagnostic("The catalog changed. Refresh before making another change."),
  CatalogInvalid: diagnostic("The catalog mapping or schema is invalid."),
  CatalogSetupRequired: diagnostic(
    "This catalog uses an older format. Move it aside and set up again with runnel add."
  ),
  CatalogTooLarge: diagnostic("The catalog exceeds the 1 MiB size limit."),
  CatalogUnavailable: diagnostic(
    "Cannot read the Runnel catalog. Check its path, permissions, and format."
  ),
  CollectionNotFound: diagnostic("The named collection does not exist."),
  ConnectionChanged: diagnostic("The connection changed. Retry with its current registration."),
  ConnectionInvalid: diagnostic("Enter a valid connection string."),
  ConnectionNameConflict: diagnostic(
    "That environment or connection already exists. Refresh its registration."
  ),
  ConnectionNotFound: diagnostic("The named connection is not configured."),
  ConnectionRequired: diagnostic("Specify a connection with -c or --connection."),
  DaemonAuthenticationFailed: diagnostic("Cannot authenticate with the Runnel server."),
  DaemonStateInvalid: diagnostic(
    "Runnel daemon metadata or permissions are invalid. Check the private runtime directory."
  ),
  DaemonStopping: diagnostic("The Runnel server is stopping."),
  DaemonUnavailable: diagnostic(
    "The Runnel server did not start. Check its runtime directory and retry."
  ),
  DatabaseNotFound: diagnostic("The named database is not known for this connection."),
  DatabaseOperationFailed: diagnostic("The database could not complete the operation."),
  DatabaseRequired: diagnostic("Specify a database with -d or --db."),
  DatabaseTimedOut: diagnostic("The database exceeded its operation deadline."),
  DatabaseUnavailable: diagnostic("Cannot reach the database server."),
  EnvironmentNotFound: diagnostic("The named environment is not configured."),
  EnvironmentRequired: diagnostic("Specify an environment with -e or --env."),
  Forbidden: diagnostic("This request is not from the paired local manager."),
  HistoryUnavailable: diagnostic("Cannot read or save private Runnel operation history."),
  InputInvalid: diagnostic(
    "The operation input is invalid. Check JSON values, names, and option shapes."
  ),
  InputTooLarge: diagnostic("The operation input exceeds its allowed size."),
  InputUnavailable: diagnostic("Cannot read the input file or stream."),
  InspectionFailed: diagnostic(
    "Cannot check the replacement connection. The connection was not changed."
  ),
  ManagementInvalid: diagnostic("Use valid environment, connection and database names."),
  ManagementUnavailable: diagnostic("Cannot complete the catalog operation."),
  NoDatabases: diagnostic("No databases are available."),
  OperationCancelled: diagnostic("The operation was cancelled."),
  OperationFailed: diagnostic("The operation could not be completed."),
  OperationOutcomeUnknown: diagnostic(
    "The result was lost. Refresh before retrying. The request was not replayed."
  ),
  OperationTimedOut: diagnostic(
    "The operation deadline expired. Database writes may already have occurred."
  ),
  OutputExists: diagnostic("The export destination already exists. Choose a new filename."),
  OutputUnavailable: diagnostic(
    "Cannot prepare or save the export file. Check the destination directory, permissions, and hard-link support."
  ),
  PermissionDenied: diagnostic("The database user does not have permission for this operation."),
  PromptCancelled: diagnostic("The prompt was cancelled."),
  PromptInputTooLong: diagnostic("The prompt input exceeds its size limit."),
  PromptTerminalRequired: diagnostic("Use an interactive terminal."),
  ProviderOperationUnsupported: diagnostic(
    "This operation requires a connection of a compatible provider."
  ),
  ProviderUnsupported: diagnostic(
    "This Runnel installation does not support the configured provider."
  ),
  QueryInvalid: diagnostic(
    "MongoDB rejected the query or pipeline. Check its operators and values."
  ),
  QueueFull: diagnostic("The database operation queue is full. Retry later."),
  RegistrationInvalid: diagnostic("Use valid environment and connection names."),
  RegistrationUnavailable: diagnostic("Cannot register the connection."),
  RequestInvalid: diagnostic("The request is invalid or exceeds its size limit."),
  ResultEncodingFailed: diagnostic(
    "Cannot encode the operation result. Use null for missing values or omit properties with nested undefined."
  ),
  ResultPrecisionLoss: diagnostic("Use --format ejson to preserve this BSON Int64 value."),
  ResultTooLarge: diagnostic(
    "The operation result exceeds its allowed size. Return a bounded result."
  ),
  // Retired: no longer returned, but kept so existing history entries stay readable.
  ScriptChanged: diagnostic(
    "The loaded entry script changed. Reset the worker before running it again."
  ),
  ScriptFailed: diagnostic(
    "The script failed. Its error details were omitted; it was not retried."
  ),
  ScriptInvalid: diagnostic(
    "Cannot load the JavaScript module and its imports. Default-export a function."
  ),
  ScriptScopeEnded: diagnostic("The script operation has already ended."),
  // Retired: no longer returned, but kept so existing history entries stay readable.
  ScriptStopped: diagnostic("The script runner was stopped. The script was not retried."),
  ScriptTimedOut: diagnostic("The script exceeded its deadline. It was not retried."),
  ScriptUnavailable: diagnostic(
    "Cannot read the JavaScript entry script. Use a regular .mjs or .js file up to 1 MiB; CLI paths resolve from the current directory."
  ),
  SecretCleanupFailed: diagnostic(
    "The catalog change was saved, but an obsolete credential could not be removed from OS storage."
  ),
  SecretInvalid: diagnostic("The connection string is empty or exceeds its size limit."),
  SecretNotFound: diagnostic(
    "The configured credential is missing. Run runnel ls, then have a human run runnel connection rotate NAME -e ENV in a terminal."
  ),
  SecretReferenceInvalid: diagnostic("The credential reference is invalid."),
  SecretUnavailable: diagnostic(
    "OS credential storage is unavailable or locked. Unlock it and retry."
  ),
  SettingsInvalid: diagnostic("Use supported timeout bounds and a boolean history setting."),
  TargetChanged: diagnostic(
    "The connection mappings changed while resolving credentials. Start a new operation to use the current catalog."
  ),
  Unauthorized: diagnostic(
    "This browser session has expired. Use a fresh pairing link from the terminal."
  ),
  WindowsCredentialTooLarge: diagnostic(
    "Windows Credential Manager accepts at most 2560 bytes per credential."
  ),
  WorkerCrashed: diagnostic(
    "The database worker exited. Requests were not retried. Database writes may already have occurred."
  ),
  WorkerProtocolError: diagnostic(
    "The database worker returned an invalid response. Requests were not retried. Database writes may already have occurred."
  ),
  WorkerRestarted: diagnostic(
    "The worker stopped after an active deadline. Queued requests were not retried."
  ),
  WorkerRestarting: diagnostic("The database worker is restarting. Retry after it finishes."),
  WorkerStopped: diagnostic("The database worker is stopped."),
  WorkerUnavailable: diagnostic("Cannot run the database operation."),
} as const;

export type ErrorCode = keyof typeof errorRegistry;
export const errorCodes = Object.keys(errorRegistry) as ErrorCode[];

export function isErrorCode(code: string): code is ErrorCode {
  return Object.hasOwn(errorRegistry, code);
}

export function registeredErrorCode(code: string): ErrorCode {
  return isErrorCode(code) ? code : "OperationFailed";
}

export function resultExitCode(result: { ok: boolean; error?: { code: string } }): number {
  return result.ok ? 0 : errorRegistry[registeredErrorCode(result.error?.code ?? "")].exitCode;
}
