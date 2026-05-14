import { sha256 } from "@noble/hashes/sha256";
import { getWebAuthnPrefix, type SigningResult } from "@swig-wallet/lib";

import type { PasskeySigner } from "./types";

export type UpstreamSigningFn = (message: Uint8Array) => Promise<SigningResult>;

export function passkeySignerToSigningFn(
  signer: PasskeySigner,
): UpstreamSigningFn {
  return async (challenge: Uint8Array): Promise<SigningResult> => {
    const assertion = await signer.sign(challenge);
    const clientDataHash = sha256(assertion.clientDataJSON);

    const message = new Uint8Array(
      assertion.authenticatorData.length + clientDataHash.length,
    );
    message.set(assertion.authenticatorData, 0);
    message.set(clientDataHash, assertion.authenticatorData.length);

    const prefix = await getWebAuthnPrefix(
      assertion.clientDataJSON,
      assertion.authenticatorData,
    );

    return {
      signature: assertion.signature,
      prefix,
      message,
    };
  };
}
