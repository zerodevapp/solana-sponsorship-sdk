import {
  createRpc,
  createRpcMessage,
  createDefaultRpcTransport,
  type RpcApi,
  type RpcTransport,
  type RpcPlan,
  type Base64EncodedWireTransaction,
  address,
  getBase64EncodedWireTransaction,
  Transaction,
  getBase64Encoder,
  type TransactionMessage,
  type ITransactionMessageWithFeePayer,
  createNoopSigner,
  type ITransactionMessageWithFeePayerSigner,
  Address,
} from "@solana/kit";

// Sponsorship types
export type SponsorshipRequest = [
  {
    message: Base64EncodedWireTransaction;
  },
];

export type SponsorshipResponse = {
  signature: string;
  fee: number;
  message: Base64EncodedWireTransaction;
  feePayer: string;
};

export type GetFeePayerResponse = {
  feePayer: Address;
};

export type RpcResponse<T> = {
  jsonrpc: "2.0";
  id: string;
  result: T;
};

// Sponsorship API
export interface SponsorshipApi {
  requestSponsorship(request: SponsorshipRequest): SponsorshipResponse;
  getFeePayer(): Address;
}

// RPC API implementation
const sponsorshipRpcApi = new Proxy({} as RpcApi<SponsorshipApi>, {
  get(
    target,
    p,
    receiver
  ): ((request: SponsorshipRequest) => RpcPlan<SponsorshipResponse>) | (() => RpcPlan<Address>) {
    const methodName = p.toString();
    if (methodName === "requestSponsorship") {
      return (request) => ({
        execute: async ({
          signal,
          transport,
        }: {
          signal?: AbortSignal;
          transport: RpcTransport;
        }) => {
          const response = (await transport({
            payload: createRpcMessage({
              methodName: "zd_sponsorSolanaTransaction",
              params: request,
            }),
            signal,
          })) as RpcResponse<SponsorshipResponse>;
          return response.result;
        },
      });
    }
    if (methodName === "getFeePayer") {
      return () => ({
        execute: async ({
          signal,
          transport,
        }: {
          signal?: AbortSignal;
          transport: RpcTransport;
        }) => {
          const response = (await transport({
            payload: createRpcMessage({
              methodName: "zd_getFeePayer",
              params: [],
            }),
            signal,
          })) as RpcResponse<GetFeePayerResponse>;
          return address(response.result.feePayer);
        },
      });
    }
    return Reflect.get(target, p, receiver);
  },
}) as RpcApi<SponsorshipApi>;

// Configuration
export interface SponsorshipConfig {
  endpoint: string;
}

// RPC client creation
export function createSponsorshipRpc(config: SponsorshipConfig) {
  return createRpc({
    api: sponsorshipRpcApi,
    transport: createDefaultRpcTransport({ url: config.endpoint }),
  });
}

// Set sponsor fee payer function
export async function setTransactionMessageSponsorFeePayer<TMessage extends TransactionMessage>(
  rpc: ReturnType<typeof createSponsorshipRpc>,
  message: TMessage
): Promise<TMessage & ITransactionMessageWithFeePayer<string>> {
  // Get the fee payer address from the RPC
  const feePayer  = await rpc.getFeePayer().send();
  
  // Return the message with the fee payer set
  return {
    ...message,
    feePayer: address(feePayer),
  } as unknown as TMessage & ITransactionMessageWithFeePayer<string>;
}

// Set sponsor fee payer function with noop signer
export async function setTransactionMessageSponsorFeePayerNoopSigner<TMessage extends TransactionMessage>(
  rpc: ReturnType<typeof createSponsorshipRpc>,
  message: TMessage
): Promise<TMessage & ITransactionMessageWithFeePayerSigner<string>> {
  // Get the fee payer address from the RPC
  const feePayer = await rpc.getFeePayer().send();

  // Create a noop signer with the fee payer address
  const feePayerSigner = createNoopSigner(address(feePayer));
  
  // Return the message with the fee payer signer set
  return {
    ...message,
    feePayer: feePayerSigner.address,
    feePayerSigner,
  } as unknown as TMessage & ITransactionMessageWithFeePayerSigner<string>;
}

// Main sponsorship function
export function sponsorTransaction(
  rpc: ReturnType<typeof createSponsorshipRpc>,
  message: Transaction
): Promise<Transaction> {
  // Encode the message to base64
  const encodedMessage = getBase64EncodedWireTransaction(message);

  // Send sponsorship request
  return rpc
    .requestSponsorship([{ message: encodedMessage }])
    .send()
    .then((response) => {
      const signature = getBase64Encoder().encode(response.signature);

      return {
        ...message,
        signatures: Object.freeze(
          {
            ...message.signatures,
            [address(response.feePayer)]: signature,
          }
        ),
      };
    });
}
