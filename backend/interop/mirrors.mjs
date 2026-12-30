import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as httpsServer } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecureContext, TLSSocket } from "node:tls";
import { fileURLToPath } from "node:url";
import ssh2 from "ssh2";

const { Server, utils } = ssh2;

const files = new Map();
const host = "127.0.0.1";
const temp = mkdtempSync(join(tmpdir(), "mirror-test-"));
const pass = randomBytes(20).toString("hex");
const name = "fixture";
const services = [];

const log = (...args) => {
    if (process.env.MIRROR_FIXTURE_TRACE) {
        console.error(...args);
    }
};

async function listen(server) {
    services.push(server);
    server.listen(0, host);
    await once(server, "listening");

    return server.address().port;
}

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
const key = privateKey.export({ type: "pkcs1", format: "pem" });
const fingerprint = createHash("sha256")
    .update(utils.parseKey(key).getPublicSSH())
    .digest("base64");

function sftp() {
    return new Server({ hostKeys: [key] }, (client) => {
        client.on("error", (e) => log(e.message));

        client
            .on("authentication", (ctx) => {
                if (ctx.method === "password" && ctx.username === name && ctx.password === pass) {
                    ctx.accept();
                } else {
                    ctx.reject(["password"]);
                }
            })
            .on("ready", () =>
                client.on("session", (accept) => {
                    accept().once("sftp", (acceptSftp) => {
                        const s = acceptSftp();

                        const path = (p) => p.replace(/\/+/g, "/");
                        const ok = (id) => s.status(id, 0);
                        const missing = (id) => s.status(id, 2);

                        const info = (dir, size) => ({
                            mode: dir ? 0o40755 : 0o100644,
                            size,
                            uid: 1,
                            gid: 1,
                            atime: 1,
                            mtime: 1,
                        });

                        const stat = (id, p) => {
                            p = path(p);
                            const data = files.get(p);

                            if (data) {
                                s.attrs(id, info(false, data.length));
                            } else if (!/\/[0-9a-f]{64}/.test(p)) {
                                s.attrs(id, info(true, 0));
                            } else {
                                missing(id);
                            }
                        };

                        s.on("REALPATH", (id) =>
                            s.name(id, [{ filename: "/", longname: "/", attrs: info(true, 0) }]),
                        );
                        s.on("STAT", stat)
                            .on("LSTAT", stat)
                            .on("FSTAT", (id, h) => stat(id, h.toString()));

                        s.on("OPEN", (id, p, flags) => {
                            p = path(p);

                            if (flags & 2) {
                                files.set(p, Buffer.alloc(0));
                            }

                            if (!files.has(p)) {
                                return missing(id);
                            }

                            s.handle(id, Buffer.from(p));
                        });

                        s.on("CLOSE", ok).on("MKDIR", ok).on("SETSTAT", ok);

                        s.on("WRITE", (id, h, off, data) => {
                            const p = h.toString();
                            const prev = files.get(p);
                            const next = Buffer.alloc(Math.max(prev.length, off + data.length));

                            prev.copy(next);
                            data.copy(next, off);
                            files.set(p, next);
                            ok(id);
                        });

                        s.on("READ", (id, h, off, len) => {
                            const data = files.get(h.toString());

                            if (!data) {
                                return missing(id);
                            }

                            if (data.length <= off) {
                                return s.status(id, 1);
                            }

                            s.data(id, data.subarray(off, off + len));
                        });

                        s.on("RENAME", (id, a, b) => {
                            if (!files.has(path(a))) {
                                return missing(id);
                            }

                            files.set(path(b), files.get(path(a)));
                            files.delete(path(a));
                            ok(id);
                        });

                        s.on("REMOVE", (id, p) => {
                            files.delete(path(p));
                            ok(id);
                        });
                    });
                }),
            );
    });
}

function ftps(options) {
    const context = createSecureContext(options);

    const secure = (s) => new TLSSocket(s, { isServer: true, secureContext: context });

    return createServer((socket) => {
        let control = socket,
            cwd = "/",
            user = false,
            logged = false,
            data,
            from,
            passive;

        const send = (line) => control.write(`${line}\r\n`);
        const path = (v) => (v.startsWith("/") ? v : `${cwd}/${v}`).replace(/\/+/g, "/");

        let pending = "";

        async function line(input) {
            const [verb, ...words] = input.split(" ");
            const arg = words.join(" ");
            log("FTP", verb);

            if (verb === "AUTH") {
                send("234 TLS ready");
                control.removeListener("data", read);
                control = secure(control);
                control.on("error", () => {});
                control.on("data", read);
                return;
            }

            if (!control.encrypted) {
                return send("530 TLS required");
            }

            if (verb === "USER") {
                user = arg === name;

                return send("331 Password");
            }

            if (verb === "PASS") {
                logged = user && arg === pass;

                return send(logged ? "230 Logged in" : "530 Invalid");
            }

            if (!logged) {
                return send("530 Login required");
            }

            if (verb === "PWD") {
                return send(`257 "${cwd}"`);
            }

            if (verb === "CWD") {
                cwd = path(arg);

                return send("250 Changed");
            }

            if (verb === "EPSV") {
                passive = createServer();

                data = once(passive, "connection").then(([s]) => {
                    passive.close();
                    const tls = secure(s);
                    tls.on("error", () => {});

                    return tls;
                });

                passive.listen(0, host);
                await once(passive, "listening");

                return send(`229 Entering Extended Passive Mode (|||${passive.address().port}|)`);
            }

            const p = path(arg);

            if (verb === "SIZE") {
                return send(files.has(p) ? `213 ${files.get(p).length}` : "550 Missing");
            }

            if (verb === "MDTM") {
                return send("213 20261201000000");
            }

            if (verb === "STOR" || verb === "RETR") {
                const tls = await data;

                if (verb === "RETR" && !files.has(p)) {
                    tls.destroy();

                    return send("550 Missing");
                }

                send("150 Opening");

                if (verb === "STOR") {
                    const chunks = [];

                    for await (const chunk of tls) {
                        chunks.push(chunk);
                    }

                    files.set(p, Buffer.concat(chunks));
                    tls.end();
                } else {
                    tls.end(files.get(p));
                }

                return send("226 Transfer complete");
            }

            if (verb === "RNFR") {
                from = p;

                return send("350 Ready");
            }

            if (verb === "RNTO") {
                if (!files.has(from)) {
                    return send("550 Missing");
                }

                files.set(p, files.get(from));
                files.delete(from);

                return send("250 Renamed");
            }

            if (verb === "DELE") {
                files.delete(p);

                return send("250 Deleted");
            }

            if (verb === "QUIT") {
                return control.end("221 Bye\r\n");
            }

            send("200 OK");
        }

        function read(chunk) {
            pending += chunk.toString();
            let n;

            while ((n = pending.indexOf("\r\n")) >= 0) {
                const command = pending.slice(0, n);
                pending = pending.slice(n + 2);
                line(command).catch(() => control.destroy());
            }
        }

        socket.on("error", () => {});
        socket.on("close", () => passive?.close());
        socket.on("data", read);
        send("220 Test");
    });
}

try {
    const ca = join(temp, "cert.pem");
    const priv = join(temp, "key.pem");

    execFileSync(
        "openssl",
        [
            "req",
            "-new",
            "-x509",
            "-nodes",
            "-newkey",
            "rsa:2048",
            "-days",
            "1",
            "-keyout",
            priv,
            "-out",
            ca,
            "-subj",
            "/CN=mirror-fixture.test",
            "-addext",
            "subjectAltName=DNS:mirror-fixture.test",
            "-addext",
            "basicConstraints=CA:FALSE",
        ],
        { stdio: "ignore" },
    );

    const options = { key: readFileSync(priv), cert: readFileSync(ca) };
    let delayed = true;

    const web = await listen(
        httpsServer(options, (req, res) => {
            if (req.url.startsWith("/delayed/")) {
                if (delayed) {
                    delayed = false;
                    return;
                }

                res.end("test data");
                return;
            }

            const data = req.url.startsWith("/external/")
                ? Buffer.from("test data")
                : files.get(req.url);
            log("HTTPS", req.method, req.url.split("/")[1], data?.length);

            if (!data && req.method !== "HEAD") {
                res.writeHead(404);
            }

            res.end(data);
        }),
    );

    const ftp = await listen(ftps(options));
    const ssh = await listen(sftp());

    const run = spawn(
        "cargo",
        ["test", "--locked", "--lib", "mirror_transfers", "--", "--ignored", "--nocapture"],
        {
            cwd: fileURLToPath(new URL("..", import.meta.url)),
            stdio: "inherit",
            env: {
                ...process.env,
                APIV3_TEST_MIRROR_CA: ca,
                APIV3_TEST_MIRROR_PASSWORD: pass,
                APIV3_TEST_FINGERPRINT: fingerprint,
                APIV3_TEST_HTTPS: String(web),
                APIV3_TEST_FTPS: String(ftp),
                APIV3_TEST_SFTP: String(ssh),
                APIV3_MIRROR_KEY: randomBytes(32).toString("hex"),
            },
        },
    );

    const [code] = await once(run, "exit");
    process.exitCode = code ?? 1;
} finally {
    for (const s of services) {
        s.close();
    }

    rmSync(temp, { recursive: true, force: true });
}
