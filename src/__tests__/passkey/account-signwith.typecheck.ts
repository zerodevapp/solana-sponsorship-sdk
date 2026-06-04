import type { ZeroDevSponsorClient } from "../../client";
import { attachAccount, type SignWith } from "../../client/account";
import type { PasskeySigner, PasskeyWallet } from "../../passkey/types";

const passkeySigner = {} as PasskeySigner;
const wallet = {} as PasskeyWallet;
const client = {} as ZeroDevSponsorClient;

const validPasskeySignWith: SignWith = {
  kind: "passkey",
  signer: passkeySigner,
};

void validPasskeySignWith;

// `signer` is optional; account.send resolves it from the namespace cache
// when omitted. The shorthand "passkey" string is still invalid — SignWith
// requires the {kind} object form.
const cacheResolvedPasskeySignWith: SignWith = { kind: "passkey" };

void cacheResolvedPasskeySignWith;

// @ts-expect-error SignWith must be the {kind} object form, not a bare string.
const shorthandPasskeySignWith: SignWith = "passkey";

void shorthandPasskeySignWith;

attachAccount({ wallet, client });

attachAccount({
  wallet,
  client,
  // @ts-expect-error passkeySigner is passed per send, not bound to the account.
  passkeySigner,
});
