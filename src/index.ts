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

export * as passkey from './passkey/index.js'

// Named root re-export so consumers (e.g. the passkey demo) can import the
// delegate guardrail shape directly instead of mirroring it.
export type { DelegatePermissions } from './passkey/permissions.js'

export {
    coseToCompressedP256,
    spkiToCompressedP256,
    extractCompressedP256,
    type PublicKeyCredentialLike
} from './passkey/index.js'
