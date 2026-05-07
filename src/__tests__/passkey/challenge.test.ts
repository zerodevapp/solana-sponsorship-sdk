import { describe, it, expect } from "bun:test";
import { computePasskeyChallenge } from "../../passkey/challenge";

describe("computePasskeyChallenge", () => {
  it("matches the known fixture (data || accounts || slot_le || odometer_le, keccak256)", () => {
    const dataPayload      = new Uint8Array([0xaa, 0xbb, 0xcc]);
    const accountsPayload  = new Uint8Array([0x01, 0x02]);
    const slot             = 42n;
    const odometer         = 7;

    const out = computePasskeyChallenge({ dataPayload, accountsPayload, slot, odometer });

    expect(out.length).toBe(32);
    expect(toHex(out)).toBe(
      // Pinned fixture: regenerate ONLY if @swig-wallet/kit is intentionally upgraded.
      "9680e1d73a8bd43d7c6981a2ea1bace6f819a32a367e5bc8c9fbafab20182618",
    );
  });
});

function toHex(b: Uint8Array): string { return Array.from(b, x => x.toString(16).padStart(2,"0")).join(""); }
