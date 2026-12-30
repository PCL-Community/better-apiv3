import { isIP } from "node:net";
import { z } from "zod";

import { duration, size } from "./units";

const positive = z.int().positive();
const seconds = duration("s").pipe(positive.max(2_147_483));
const bytes = size.pipe(positive);
const database = z
    .strictObject({
        poolSize: positive.max(200).default(20),
        statementTimeout: duration("ms").pipe(positive.max(120_000)).default(10_000),
    })
    .prefault({});
const command = z
    .string()
    .trim()
    .min(1)
    .refine((value) => !value.includes("\0"), "Invalid command path");
const githubId = z.union([
    positive.transform(String),
    z.string().regex(/^[1-9]\d*$/, "Expected a numeric GitHub ID"),
]);

export const settingsSchema = z
    .strictObject({
        database: z.strictObject({ web: database, worker: database }).prefault({}),
        security: z
            .strictObject({
                requirePasskey: z.boolean().default(false),
                trustedProxies: z
                    .array(
                        z
                            .string()
                            .trim()
                            .refine(
                                (ip) => isIP(ip) !== 0 && !ip.includes("%"),
                                "Expected an IPv4 or IPv6 address",
                            ),
                    )
                    .default([]),
                login: z
                    .strictObject({
                        allowedGitHubIds: z.array(githubId).default([]),
                        ruleCombinator: z.enum(["any", "all"]).default("any"),
                    })
                    .prefault({}),
            })
            .prefault({}),
        rateLimit: z
            .strictObject({
                enabled: z.boolean().default(true),
                public: positive.default(300),
                adminWrite: positive.default(120),
            })
            .prefault({}),
        concurrency: z
            .strictObject({
                public: positive.max(8192).default(512),
                admin: positive.max(1024).default(64),
                observeOnly: z.boolean().default(false),
            })
            .prefault({}),
        cache: z
            .strictObject({
                maxConcurrentLoads: positive.max(1024).default(48),
                staleGrace: duration("s").pipe(z.int().min(0).max(3600)).default(300),
            })
            .prefault({}),
        events: z
            .strictObject({
                maxConnections: positive.default(200),
                maxConnectionsPerUser: positive.default(5),
            })
            .prefault({}),
        upload: z
            .strictObject({
                maxFileSize: bytes.default(2 * 1024 ** 3),
                maxConcurrent: positive.default(8),
                maxConcurrentPerProject: positive.default(6),
                maxConcurrentPerPlan: positive.default(4),
                reservedDiskSpace: size.default(512 * 1024 ** 2),
                maxTemporaryStorage: bytes.default(8 * 1024 ** 3),
                idleTimeout: seconds.default(60),
                timeout: duration("s").pipe(positive.max(86400)).default(1800),
            })
            .prefault({}),
        project: z
            .strictObject({
                maxStorage: bytes.default(20 * 1024 ** 3),
                maxPendingJobs: positive.default(512),
                maxPendingJobSize: bytes.default(80 * 1024 ** 3),
            })
            .prefault({}),
        worker: z
            .strictObject({
                concurrency: positive.default(1),
                metricsPort: z.int().min(0).max(65535).default(0),
                jobLease: seconds.default(60),
                maxAttempts: positive.default(3),
            })
            .prefault({}),
        mirror: z
            .strictObject({
                verifyReadback: z.boolean().default(true),
                maxReadbackSize: bytes.default(64 * 1024 ** 2),
                maxRetries: positive.max(20).default(5),
                timeout: seconds.default(1200),
            })
            .prefault({}),
        distribution: z
            .strictObject({
                manifestExpiry: duration("d").pipe(positive.max(365)).default(30),
            })
            .prefault({}),
        logging: z
            .strictObject({
                level: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
            })
            .prefault({}),
        tools: z
            .strictObject({
                sqv: command.default("sqv"),
                dpkgDeb: command.default("dpkg-deb"),
                rpm: command.default("rpm"),
                rpmkeys: command.default("rpmkeys"),
                createrepoC: command.default("createrepo_c"),
                xz: command.default("xz"),
            })
            .prefault({}),
    })
    .superRefine(({ upload, events, project }, ctx) => {
        const check = (path: string, value: number, limitPath: string, limit: number) => {
            if (value > limit) {
                ctx.addIssue({
                    code: "custom",
                    path: path.split("."),
                    message: `Must not exceed ${limitPath}`,
                });
            }
        };
        check(
            "upload.maxConcurrentPerProject",
            upload.maxConcurrentPerProject,
            "upload.maxConcurrent",
            upload.maxConcurrent,
        );
        check(
            "upload.maxConcurrentPerPlan",
            upload.maxConcurrentPerPlan,
            "upload.maxConcurrentPerProject",
            upload.maxConcurrentPerProject,
        );
        check("upload.idleTimeout", upload.idleTimeout, "upload.timeout", upload.timeout);
        check(
            "upload.maxFileSize",
            upload.maxFileSize,
            "upload.maxTemporaryStorage",
            upload.maxTemporaryStorage,
        );
        check("upload.maxFileSize", upload.maxFileSize, "project.maxStorage", project.maxStorage);
        check(
            "events.maxConnectionsPerUser",
            events.maxConnectionsPerUser,
            "events.maxConnections",
            events.maxConnections,
        );
    });

export type Settings = z.output<typeof settingsSchema>;
export type Service = keyof Settings["database"];
