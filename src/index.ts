export {
    type SponsorshipApi,
    type SponsorshipRpc,
    type SponsorshipRpcRequest,
    type SponsorshipRequest,
    type SponsorshipResponse,
    type SponsorshipConfig,
    type GetFeePayerResponse,
    type RpcError,
    type RpcResponse,
    SponsorshipError,
    createSponsorshipRpc,
    sponsorTransaction,
    setTransactionMessageSponsorFeePayer,
    setTransactionMessageSponsorFeePayerNoopSigner
} from './sponsorship.js'

export * as passkey from './passkey/index.js'

export {
    coseToCompressedP256,
    spkiToCompressedP256,
    extractCompressedP256,
    type PublicKeyCredentialLike
} from './passkey/index.js'
