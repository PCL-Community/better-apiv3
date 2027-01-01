import type { Schema } from "@/api/contract";

export type SigningKeyUsage = Schema["ResultSigningKey"]["usage"];
export type SignatureScheme = Schema["ResultSigningKey"]["scheme"];

export const signingKeyUsageValues = [
    "sparkle_feed",
    "sparkle_archive",
    "apt_repo",
    "rpm_repo",
    "rpm_package",
] as const satisfies readonly SigningKeyUsage[];

export type Format = Schema["ResultFormat"];
export type Kind = Format | "sparkle";

export type Delivery = Schema["ResultDelivery"];
export type Feed = Schema["ResultFeed"];
export type Repository = Schema["ResultRepository"];
export type Configuration = Delivery["settings"];
export type PublicKey = Delivery["keys"][number];
