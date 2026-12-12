// Synthetic script child for supervisor tests. It never loads a script, driver or credential store.
// The request's env picks the behavior; results report the child's pid.
let active;
const result = (id, value) => ({
  type: "result",
  id,
  result: {
    ok: true,
    data: { env: "local", db: "accounts", format: "json", value, limits: { bytes: 524288 } },
  },
});
process.on("message", (message) => {
  if (message.type === "shutdown") {
    if (active?.mode === "stuck") return;
    if (active?.mode === "late") process.send(result(active.id, "late"));
    process.exit(0);
  }
  const { id, request } = message;
  active = { id, mode: request.env };
  if (request.env === "crash") process.exit(81);
  if (request.env === "invalid")
    process.send({ ...result(id, null), result: { ok: true, data: { nativeHandle: true } } });
  if (request.env === "oversized") process.send(result(id, "x".repeat(1024 * 1024)));
  if (["hang", "stuck", "late", "invalid", "oversized"].includes(request.env)) return;
  setTimeout(
    () => {
      active = undefined;
      process.send(result(id, { pid: process.pid, timeoutMs: request.timeoutMs }));
    },
    request.env === "slow" ? 100 : 0
  );
});
if (!process.env.RUNNEL_HOME?.endsWith("no-ready")) process.send({ type: "ready" });
