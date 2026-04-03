export {
    type SponsorshipApi,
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
} from './sponsorship'