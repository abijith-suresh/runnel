import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";

// This directory emulates OS credential storage. It is outside RUNNEL_HOME.
export class AsyncEntry {
  constructor(service, id, _options, home = process.env.RUNNEL_HOME) {
    if (service !== "runnel" || !/^[\w-]+$/.test(id)) throw new Error("Invalid vault entry");
    this.file = join(dirname(home), "vault", id);
  }
  async setPassword(value) {
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, value, { flag: "wx", mode: 0o600 });
  }
  async getPassword() {
    return readFile(this.file, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  }
  async deleteCredential() {
    await rm(this.file, { force: true });
    return true;
  }
}

export function installVault() {
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@napi-rs/keyring") return { url: import.meta.url, shortCircuit: true };
      return next(specifier, context);
    },
  });
}
