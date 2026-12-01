import { installVault } from "./catalog-vault.mjs";

installVault();
// Replace TTY metadata only. The production readline prompt still reads stdin and owns echo.
Object.assign(process.stdin, {
  isTTY: true,
  isRaw: false,
  setRawMode(raw) {
    this.isRaw = raw;
    return this;
  },
});
Object.assign(process.stderr, { isTTY: true });
