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

// @ts-expect-error passkey signing requires an explicit signer.
const shorthandPasskeySignWith: SignWith = "passkey";

void shorthandPasskeySignWith;

attachAccount({ wallet, client });

attachAccount({
  wallet,
  client,
  // @ts-expect-error passkeySigner is passed per send, not bound to the account.
  passkeySigner,
});
