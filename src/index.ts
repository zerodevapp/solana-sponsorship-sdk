export {
    type SponsorshipApi,
    type SponsorshipRpc,
    type SponsorshipRpcRequest,
    type SponsorshipRequest,
    type SponsorshipResponse,
    type LegacySponsorshipResponse,
    type SponsorshipMode,
    type SponsorshipConfig,
    type GetFeePayerResponse,
    type RpcError,
    type RpcResponse,
    SponsorshipError,
    SponsorshipUnavailable,
    createSponsorshipRpc,
    sponsorTransaction
} from './sponsorship.js'

export {
    createZeroDevSponsorClient,
    ChainId,
    sponsorshipEndpointFor,
    getSwigCreateAssociatedTokenIdempotentInstruction,
    getSwigTransferSolInstruction,
    getSwigTransferTokenInstruction,
    type ZeroDevSponsorClient,
    type ZeroDevSponsorClientConfig,
    type Network,
    type SwigCreateAssociatedTokenIdempotentParams,
    type SwigTransferSolParams,
    type SwigTransferTokenParams,
    type SponsorAndSendParams,
    type SponsorAndSendResult,
    type ExportedSession,
    type ImportSessionOptions,
    type PasskeyAccount,
    type Credential,
} from './client/index.js'

export type { FundingOffer, TransferApproval, TransferTokenParams } from './client/transfer-token.js'
export {
    InsufficientNativeFunding,
    UnsupportedNativeFundingRoute,
} from './funding/errors.js'
export type { GetNativeSwap } from './funding/native-swap.js'

export * as passkey from './passkey/index.js'

export {
    coseToCompressedP256,
    spkiToCompressedP256,
    extractCompressedP256,
    type PublicKeyCredentialLike
} from './passkey/index.js'
