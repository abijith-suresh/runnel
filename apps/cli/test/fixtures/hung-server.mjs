import { startDaemon } from "../../dist/daemon-server.js";

await startDaemon(process.env.RUNNEL_HOME, { instance: process.argv[2].split("=")[1] });
process.send({ ready: true }, () => {
  for (;;) {} // Simulate an event loop that cannot answer IPC.
});
