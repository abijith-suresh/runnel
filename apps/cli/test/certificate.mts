import { generateKeyPairSync } from "node:crypto";

const der = (tag: number, ...parts: (Buffer | string)[]) => {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part)));
  const { length } = body;
  const size = length < 128 ? [length] : [0x82, length >> 8, length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const algorithms = {
  "RSA with SHA-256": der(48, der(6, Buffer.from("2a864886f70d01010b", "hex")), der(5)),
  /** Without parameters, which stands for SHA-1. */
  "RSA-PSS": der(48, der(6, Buffer.from("2a864886f70d01010a", "hex")), der(48)),
  Ed25519: der(48, der(6, Buffer.from("2b6570", "hex"))),
};

/** A certificate that names this algorithm for its signature. Nobody here checks the signature. */
export function certificate(algorithm: keyof typeof algorithms) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const signed = algorithms[algorithm];
  const name = der(48);
  const body = der(
    48,
    der(2, "\x01"),
    signed,
    name,
    der(48, der(23, "200101000000Z"), der(23, "491231235959Z")),
    name,
    publicKey.export({ format: "der", type: "spki" })
  );
  const raw = der(48, body, signed, der(3, Buffer.alloc(257)));
  return {
    key: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${raw.toString("base64")}\n-----END CERTIFICATE-----\n`,
  };
}
