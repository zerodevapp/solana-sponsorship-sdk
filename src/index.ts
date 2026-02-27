export {
    type SponsorshipRequest,
    type SponsorshipResponse,
    type SponsorshipConfig,
    type RpcError,
    SponsorshipError,
    createSponsorshipRpc,
    sponsorTransaction,
    setTransactionMessageSponsorFeePayer,
    setTransactionMessageSponsorFeePayerNoopSigner
} from './sponsorship'