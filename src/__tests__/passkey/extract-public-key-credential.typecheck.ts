import { extractCompressedP256 } from "../../passkey/extract";

declare const credential: PublicKeyCredential;

const compressed: Uint8Array = extractCompressedP256(credential);

void compressed;
