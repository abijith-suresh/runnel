import { catalogDirectory } from "./catalog.js";
import { startDaemon } from "./daemon-server.js";
import { instanceArgument } from "./server-process.js";

// Internal detached entry point. Only the CLI client launches it.
try {
  const flag = process.argv[2];
  const instance = flag?.slice(instanceArgument("").length);
  if (!instance || !/^[a-f0-9-]{36}$/.test(instance) || flag !== instanceArgument(instance))
    throw new Error("Missing server instance.");
  const daemon = await startDaemon(catalogDirectory(), { instance });
  process.on("SIGTERM", () => void daemon.stop());
  process.on("SIGINT", () => void daemon.stop());
  await daemon.closed;
  // A timed-out native credential call can retain a handle after application cleanup.
  process.exit(0);
} catch {
  process.exitCode = 1;
}
