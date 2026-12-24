import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const IMAGES = {
  postgres: "docker.io/library/postgres:17.12-alpine",
  old: "docker.io/library/postgres:11.22-alpine",
  pgbouncer: "docker.io/edoburu/pgbouncer:v1.26.2-p0",
  // Before 1.22, a client that sets no name works under the one of the client before it.
  oldPgbouncer: "docker.io/edoburu/pgbouncer:1.21.0-p2",
  cockroach: "docker.io/cockroachdb/cockroach:v25.4.24",
};
const BOUNCERS = { bouncer: 6432, old_bouncer: 6433 };
const PORTS = { plain: 5432, tls: 5433, old: 5434, ...BOUNCERS, cockroach: 26257 };

const LIMITED = ["plain", "tls", ...Object.keys(BOUNCERS)].map((name) => `limited_${name}`);

/** Names that PgBouncer has for the database "shop", and how many connections to Postgres each has. */
const ALIASES = {
  ...{ shop: 1, alias: 1, queue: 1, scripts: 1, shared: 2 },
  ...{ blocked: 1, crashed: 1, late: 1, renamed: 1, midway: 1, full: 3 },
};

const run = promisify(execFile);
const podman = async (...args) => (await run("podman", args)).stdout.trim();
async function ready(...args) {
  const deadline = Date.now() + 60000;
  for (;;) {
    try {
      return await podman("exec", ...args);
    } catch (error) {
      const state = await podman("inspect", args[0], "--format", "{{.State.Status}}");
      if (state !== "running" || Date.now() > deadline)
        throw new Error((await run("podman", ["logs", args[0]])).stderr, { cause: error });
      await delay(200);
    }
  }
}

function certificates(dir) {
  mkdirSync(dir);
  const openssl = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const signed = (name, subject, ...extensions) => {
    openssl(
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.csr`,
      "-subj",
      `/CN=${subject}`
    );
    writeFileSync(join(dir, `${name}.ext`), extensions.join("\n"));
    openssl(
      "x509",
      "-req",
      "-in",
      `${name}.csr`,
      "-CA",
      "ca.crt",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-days",
      "2",
      "-extfile",
      `${name}.ext`,
      "-out",
      `${name}.crt`
    );
  };
  for (const name of ["ca", "other-ca"])
    openssl(
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.crt`,
      "-subj",
      `/CN=${name}`
    );
  for (const [name, ...algorithm] of [
    ["ed25519", "-newkey", "ed25519"],
    ["pss-sha1", "-newkey", "rsa:2048", "-sha1", "-sigopt", "rsa_padding_mode:pss"],
  ])
    openssl(
      "req",
      "-x509",
      ...algorithm,
      "-nodes",
      "-days",
      "2",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.crt`,
      "-subj",
      "/CN=localhost"
    );
  signed("server", "localhost", "subjectAltName=DNS:localhost");
  signed("client", "certuser");
}

/**
 * Starts Postgres with and without TLS, an old Postgres, two versions of PgBouncer in transaction
 * mode and CockroachDB in one pod of their own, bound to 127.0.0.1. The SQL runs in the database
 * `shop` as its owner. The users `limited_...`, one for each way in, can
 * do the same with 3 connections. `files` is a new directory, which the containers see under the same path. All of them are gone when this process
 * ends.
 */
export async function servers(files, { postgres, old, cockroach }) {
  const pod = `runnel-check-${randomUUID()}`;
  const password = randomUUID();
  const certs = join(files, "certs");
  // Only root inside a container is the user who may read `files`.
  const inside = "/tmp/files";
  const copy = `cp -r ${files} ${inside}; chown -R postgres ${inside};`;
  certificates(certs);
  const write = (name, text) => writeFileSync(join(files, name), text);
  const roles = `
    create role owner login password '${password}';
    create role reader login password '${password}';
    create role outsider login password '${password}';
    create role certuser login;
    ${LIMITED.map((name) => `create role ${name} login password '${password}' connection limit 3 in role owner;`).join("\n")}
    create database shop owner owner;
    create database locked;
    revoke connect on database locked from public;
    revoke connect on database shop from public;
    grant connect on database shop to reader;
    grant connect on database shop to certuser;
  `;
  for (const [name, sql] of Object.entries({ postgres, old }))
    write(`${name}.sql`, `${roles}\\connect shop\nset role owner;\n${sql}`);
  write(
    "hba.conf",
    "local all all trust\nhostssl all certuser all cert\nhostssl all owner,limited_tls all scram-sha-256\nhost all reader,postgres all scram-sha-256\n"
  );
  const aliases = Object.entries(ALIASES).map(
    ([name, size]) => `${name} = host=127.0.0.1 port=${PORTS.plain} dbname=shop pool_size=${size}`
  );
  for (const [name, port] of Object.entries(BOUNCERS))
    write(
      `${name}.ini`,
      `[databases]
${aliases.join("\n")}
[pgbouncer]
listen_addr = 0.0.0.0
listen_port = ${port}
auth_type = scram-sha-256
auth_file = ${inside}/users.txt
pool_mode = transaction
`
    );
  write(
    "users.txt",
    ["owner", "reader", ...LIMITED].map((name) => `"${name}" "${password}"\n`).join("")
  );
  write(
    "cockroach.sql",
    `create user owner with password '${password}';
    create user reader with password '${password}';
    create database shop owner owner;
    use shop;
    set role owner;
    ${cockroach}`
  );

  // Also when someone stops the check halfway.
  process.once("exit", () =>
    execFileSync("podman", ["pod", "rm", "--force", "--ignore", "--time", "0", pod], {
      stdio: "ignore",
    })
  );
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
  const start = (name, image, options, ...command) =>
    podman(
      "run",
      "--detach",
      "--pod",
      pod,
      "--name",
      `${pod}-${name}`,
      "--volume",
      `${files}:${files}:ro`,
      ...options,
      image,
      ...command
    );
  const server = (name, version, ...settings) =>
    start(
      name,
      IMAGES[version],
      [
        "--env",
        `POSTGRES_PASSWORD=${password}`,
        "--tmpfs",
        "/var/lib/postgresql/data",
        "--volume",
        `${files}/${version}.sql:/docker-entrypoint-initdb.d/shop.sql:ro`,
        "--entrypoint",
        "sh",
      ],
      "-ec",
      `${copy} exec docker-entrypoint.sh postgres "$@"`,
      "sh",
      ...["fsync=off", `port=${PORTS[name]}`, ...settings].flatMap((setting) => ["-c", setting])
    );
  await podman(
    "pod",
    "create",
    "--name",
    pod,
    ...Object.values(PORTS).flatMap((port) => ["--publish", `127.0.0.1::${port}`])
  );
  await Promise.all([
    server("plain", "postgres"),
    server("old", "old"),
    server(
      "tls",
      "postgres",
      "ssl=on",
      `ssl_cert_file=${inside}/certs/server.crt`,
      `ssl_key_file=${inside}/certs/server.key`,
      `ssl_ca_file=${inside}/certs/ca.crt`,
      `hba_file=${inside}/hba.conf`
    ),
    ...Object.entries({ bouncer: IMAGES.pgbouncer, old_bouncer: IMAGES.oldPgbouncer }).map(
      ([name, image]) =>
        start(
          name,
          image,
          ["--user", "root", "--entrypoint", "sh"],
          "-ec",
          `${copy} exec pgbouncer -u postgres ${inside}/${name}.ini`
        )
    ),
    start(
      "cockroach",
      IMAGES.cockroach,
      ["--entrypoint", "sh", "--tmpfs", "/cockroach/cockroach-data"],
      "-ec",
      `for cert in "ca" "node localhost 127.0.0.1" "client root"; do
          cockroach cert create-$cert --certs-dir=/tmp/certs --ca-key=/tmp/ca.key; done
        exec cockroach start-single-node --certs-dir=/tmp/certs --advertise-host=localhost --accept-sql-without-tls --cache=128MiB --max-sql-memory=256MiB`
    ),
  ]);
  const cockroachSql = ["cockroach", "sql", "--certs-dir=/tmp/certs", "--host=127.0.0.1"];
  const [published] = await Promise.all([
    podman("port", `${pod}-plain`),
    ...["plain", "tls", "old"].map((name) =>
      ready(`${pod}-${name}`, "pg_isready", "-h", "127.0.0.1", "-p", String(PORTS[name]))
    ),
    ready(`${pod}-cockroach`, ...cockroachSql, "-e", "select 1").then(() =>
      podman("exec", `${pod}-cockroach`, ...cockroachSql, "-f", join(files, "cockroach.sql"))
    ),
  ]);
  const ports = Object.fromEntries(
    Object.entries(PORTS).map(([name, port]) => [
      name,
      Number(new RegExp(`^${port}/tcp -> 127\\.0\\.0\\.1:(\\d+)$`, "m").exec(published)[1]),
    ])
  );
  return {
    password,
    certs,
    ports,
    /** Runs `psql` beside the servers, with their ports as seen from there. */
    psql: (...args) => podman("exec", `${pod}-plain`, "psql", "-X", "-w", "-At", ...args),
    /** Gives the server with TLS another certificate. */
    certify: async (name) => {
      const files = ["crt", "key"].map(
        (type) => `cat ${inside}/certs/${name}.${type} > ${inside}/certs/server.${type}`
      );
      await podman("exec", `${pod}-tls`, "sh", "-c", files.join("; "));
      await podman(
        ...["exec", `${pod}-tls`, "psql", "-U", "postgres", "-p", String(PORTS.tls)],
        ...["-c", "select pg_reload_conf()"]
      );
      await delay(500);
    },
    inside: PORTS,
  };
}
