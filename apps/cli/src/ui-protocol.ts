import * as Schema from "effect/Schema";
import { catalogSetupMessage } from "./catalog.js";

const name = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));
const uri = Schema.String.check(Schema.isMaxLength(16384));
const revision = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const target = { env: name, connection: name };
const request = Schema.Union([
  Schema.Struct({ action: Schema.Literal("registerConnection"), ...target, uri, revision }),
  Schema.Struct({ action: Schema.Literal("renameConnection"), ...target, name, revision }),
  Schema.Struct({ action: Schema.Literal("renameEnvironment"), env: name, name, revision }),
  Schema.Struct({ action: Schema.Literal("removeConnection"), ...target, revision }),
  Schema.Struct({ action: Schema.Literal("removeEnvironment"), env: name, revision }),
  Schema.Struct({ action: Schema.Literal("replaceCredential"), ...target, uri, revision }),
  Schema.Struct({ action: Schema.Literal("test"), ...target }),
  Schema.Struct({ action: Schema.Literal("settings"), patch: Schema.Unknown, revision }),
  Schema.Struct({ action: Schema.Literal("stopServer") }),
]);
export type ManagerOperation = typeof request.Type;
export const decodeManagerOperation = Schema.decodeUnknownSync(request, {
  onExcessProperty: "error",
});
export const decodePairing = Schema.decodeUnknownSync(
  Schema.Struct({ code: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)) }),
  { onExcessProperty: "error" }
);

/** Responses never include upstream exception text or a reflected input. */
export function managerError(code: string) {
  const messages: Record<string, string> = {
    RequestInvalid: "The management request is invalid or exceeds its limits.",
    Unauthorized: "This session has ended. Run runnel ui for a new link.",
    Forbidden: "This request is not from the paired local manager.",
    Busy: "The manager is busy. Refresh before making another change.",
    CatalogSetupRequired: catalogSetupMessage,
    CatalogChanged: "Something changed elsewhere. Check the list and try again.",
    ConnectionNameConflict: "That name is already in use.",
    ConnectionChanged: "The connection changed. Refresh before replacing credentials.",
    ConnectionNotFound: "The connection is not configured. Refresh the catalog.",
    EnvironmentNotFound: "The environment is not configured. Refresh the catalog.",
    ConnectionInvalid: "Enter a valid mongodb:// or mongodb+srv:// connection string.",
    WindowsCredentialTooLarge:
      "Windows Credential Manager accepts at most 2560 bytes per credential.",
    SecretInvalid: "Enter a connection string of at most 16 KiB.",
    SecretNotFound: "The stored credential is missing. Replace the connection credential.",
    SecretUnavailable: "OS credential storage is unavailable or locked. Unlock it and retry.",
    PermissionDenied: "The database user does not have permission to list databases.",
    AuthenticationFailed: "MongoDB rejected the credentials.",
    DatabaseUnavailable: "Cannot reach MongoDB.",
    DatabaseTimedOut: "MongoDB exceeded its operation deadline.",
    InspectionFailed: "Cannot check the connection.",
    OperationCancelled:
      "The request was cancelled. Refresh to check whether a catalog change completed.",
    OperationOutcomeUnknown:
      "The result was lost. Refresh before retrying. The request was not replayed.",
    SettingsInvalid: "Use whole minutes and a history size from 10 to 1000.",
    HistoryUnavailable: "Cannot read operation history.",
    CatalogBusy: "Another process is updating the catalog. Refresh before trying again.",
    CatalogTooLarge: "The catalog exceeds the 1 MiB size limit.",
    ManagementInvalid: "Use valid environment, connection and database names.",
    RegistrationInvalid: "Use valid environment and connection names.",
  };
  return Object.hasOwn(messages, code)
    ? { code, message: messages[code]! }
    : {
        code: "ManagementUnavailable",
        message: "Cannot complete this operation. Refresh before trying again.",
      };
}
