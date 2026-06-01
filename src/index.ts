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

export {
    createZeroDevSponsorClient,
    ChainId,
    sponsorshipEndpointFor,
    getSwigTransferSolInstruction,
    exportSession,
    importSession,
    attachAccount,
    type ZeroDevSponsorClient,
    type ZeroDevSponsorClientConfig,
    type Network,
    type SwigTransferSolParams,
    type SponsorAndSendParams,
    type SponsorAndSendResult,
    type ExportedSession,
    type ImportSessionOptions,
    type PasskeyAccount,
    type AttachAccountParams,
} from './client/index.js'

export * as passkey from './passkey/index.js'

export {
    coseToCompressedP256,
    spkiToCompressedP256,
    extractCompressedP256,
    type PublicKeyCredentialLike
} from './passkey/index.js'
