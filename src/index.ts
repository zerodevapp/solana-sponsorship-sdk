export {
    type SponsorshipRequest,
    type SponsorshipResponse,
    type SponsorshipConfig,
    type EstimateCostResponse,
    type RpcError,
    SponsorshipError,
    createSponsorshipRpc,
    estimateSponsorCost,
    sponsorTransaction,
    setTransactionMessageSponsorFeePayer,
    setTransactionMessageSponsorFeePayerNoopSigner
} from './sponsorship'