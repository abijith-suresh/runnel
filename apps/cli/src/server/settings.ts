import * as S from "effect/Schema";
import { LIMITS, type Settings } from "../protocol.ts";

export const defaults: Settings = {
  idleTimeoutMs: 1800000,
  poolIdleTimeoutMs: 300000,
  scriptTimeoutMs: 300000,
  historyEnabled: true,
  historyLimit: 1000,
  theme: "system",
};
export const integer = ([minimum, maximum]: readonly [number, number]) =>
  S.Number.check(S.isInt(), S.isBetween({ minimum, maximum }));
const { idleTimeoutMs, poolIdleTimeoutMs, scriptTimeoutMs, historyLimit } = LIMITS.settings;
export const fields = {
  idleTimeoutMs: S.optionalKey(integer(idleTimeoutMs)),
  poolIdleTimeoutMs: S.optionalKey(integer(poolIdleTimeoutMs)),
  scriptTimeoutMs: S.optionalKey(integer(scriptTimeoutMs)),
  historyEnabled: S.optionalKey(S.Boolean),
  historyLimit: S.optionalKey(integer(historyLimit)),
  theme: S.optionalKey(S.Literals(["system", "dark", "light"])),
};
