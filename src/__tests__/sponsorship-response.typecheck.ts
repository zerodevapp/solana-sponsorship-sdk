import type { SponsorAndSendResult, SponsorshipResponse } from "../index.js";

type Assert<T extends true> = T;
type ExactKeys<T, Keys extends PropertyKey> = [keyof T] extends [Keys]
  ? [Keys] extends [keyof T]
    ? true
    : false
  : false;

export type ServerSponsorshipResult = Assert<
  ExactKeys<SponsorshipResponse, "signature" | "feePayer">
>;
export type PublicSendResult = Assert<
  ExactKeys<SponsorAndSendResult, "signature" | "feePayer" | "confirmation">
>;
