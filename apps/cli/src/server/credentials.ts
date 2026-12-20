import { randomUUID } from "node:crypto";
import type { AsyncEntry } from "@napi-rs/keyring";
import { RunnelError } from "../protocol.ts";

async function withEntry<A>(reference: string, run: (entry: AsyncEntry) => Promise<A>) {
  const id = /^keyring:runnel\/([A-Za-z0-9_-]{1,128})$/.exec(reference)?.[1];
  if (!id) throw new RunnelError("CatalogInvalid");
  try {
    const { AsyncEntry } = await import("@napi-rs/keyring");
    // The Linux kernel keyring would lose entries on reboot.
    return await run(new AsyncEntry("runnel", id, { linux: { store: "secret-service" } }));
  } catch {
    throw new RunnelError("CredentialStoreUnavailable");
  }
}

export async function storeCredential(uri: string): Promise<string> {
  if (process.platform === "win32" && Buffer.byteLength(uri, "utf16le") > 2560)
    throw new RunnelError("CredentialTooLarge");
  const reference = `keyring:runnel/${randomUUID()}`;
  await withEntry(reference, async (entry) => {
    try {
      await entry.setPassword(uri);
    } catch (error) {
      // A native write may have persisted the password before failing.
      await entry.deleteCredential();
      throw error;
    }
  });
  return reference;
}

export async function readCredential(reference: string): Promise<string> {
  const value = await withEntry(reference, (entry) => entry.getPassword());
  if (value == null) throw new RunnelError("CredentialNotFound");
  return value;
}

export async function deleteCredential(reference: string): Promise<void> {
  await withEntry(reference, (entry) => entry.deleteCredential());
}
