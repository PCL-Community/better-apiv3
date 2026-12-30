import type { Schema } from "./contract";

export type Format = "apt" | "rpm";
export type Kind = Format | "sparkle";

export type Delivery = Schema["ResultDelivery"];
export type Feed = Schema["ResultFeed"];
export type Repository = Schema["ResultRepository"];
export type Configuration = Delivery["settings"];
export type PublicKey = Delivery["keys"][number];
