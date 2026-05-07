/**
 * Challenge derivation for swig-wallet Secp256r1 (passkey) authorities.
 *
 * @swig-wallet/kit@1.9.1 does NOT export a standalone challenge hash helper.
 * The digest logic lives inside `prepareSecp256r1Payload` in @swig-wallet/lib
 * (node_modules/@swig-wallet/lib/dist/index.js, function at line ~3925).
 *
 * Canonical preimage (mirrors upstream exactly):
 *   message = dataPayload || accountsPayload || slot_le64 || odometer_le32
 *   challenge = keccak256(message)
 *
 * `accountsPayload` is the already-encoded account-metas bytes returned by
 * `getSignV2Instruction.preview(...)` — callers must NOT re-encode it.
 *
 * If @swig-wallet/kit is upgraded and the preimage layout changes, the
 * pinned fixture in challenge.test.ts will fail, forcing an explicit bump.
 */
import { keccak_256 } from "@noble/hashes/sha3";

export function computePasskeyChallenge(params: {
  dataPayload: Uint8Array;
  accountsPayload: Uint8Array;
  slot: bigint;
  odometer: number;
}): Uint8Array {
  const { dataPayload, accountsPayload, slot, odometer } = params;

  // 8-byte little-endian slot
  const slotBytes = new Uint8Array(8);
  new DataView(slotBytes.buffer).setBigUint64(0, slot, /* littleEndian= */ true);

  // 4-byte little-endian odometer
  const odometerBytes = new Uint8Array(4);
  new DataView(odometerBytes.buffer).setUint32(0, odometer, /* littleEndian= */ true);

  const message = new Uint8Array(
    dataPayload.length +
    accountsPayload.length +
    slotBytes.length +
    odometerBytes.length,
  );
  let offset = 0;
  message.set(dataPayload, offset);    offset += dataPayload.length;
  message.set(accountsPayload, offset); offset += accountsPayload.length;
  message.set(slotBytes, offset);      offset += slotBytes.length;
  message.set(odometerBytes, offset);

  return keccak_256(message);
}
