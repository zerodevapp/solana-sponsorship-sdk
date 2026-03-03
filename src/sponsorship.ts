import {
  createRpc,
  createRpcMessage,
  type RpcApi,
  type RpcTransport,
  type RpcPlan,
  type Base64EncodedWireTransaction,
  address,
  getBase64EncodedWireTransaction,
  Transaction,
  getBase58Encoder,
  type TransactionMessage,
  type ITransactionMessageWithFeePayer,
  createNoopSigner,
  type ITransactionMessageWithFeePayerSigner,
  Address,
} from "@solana/kit";

// Sponsorship types
export type SponsorshipRequest = [
  message: Base64EncodedWireTransaction
];

export type SponsorshipResponse = {
  signature: string;
  feePayer: string;
  fee: number;
  message: Base64EncodedWireTransaction;
};

export type GetFeePayerResponse = {
  feePayer: Address;
};

export type EstimateCostResponse = {
  totalCost: number; // lamports
};

export type RpcError = {
  code: number;
  message: string;
  data?: unknown;
};

export type RpcResponse<T> = {
  jsonrpc: "2.0";
  id: string;
  result?: T;
  error?: RpcError;
};

export class SponsorshipError extends Error {
  code: number;
  data?: unknown;

  constructor(rpcError: RpcError) {
    super(rpcError.message);
    this.name = "SponsorshipError";
    this.code = rpcError.code;
    this.data = rpcError.data;
  }
}

function unwrapRpcResponse<T>(response: RpcResponse<T>): T {
  if (response.error) {
    throw new SponsorshipError(response.error);
  }
  return response.result as T;
}

// Sponsorship API
export interface SponsorshipApi {
  requestSponsorship(request: SponsorshipRequest): SponsorshipResponse;
  getFeePayer(): Address;
  estimateSponsorCost(request: SponsorshipRequest): EstimateCostResponse;
}

// RPC API implementation
const sponsorshipRpcApi = new Proxy({} as RpcApi<SponsorshipApi>, {
  get(
    target,
    p,
    receiver
  ):
    | ((request: SponsorshipRequest) => RpcPlan<SponsorshipResponse>)
    | (() => RpcPlan<Address>)
    | ((request: SponsorshipRequest) => RpcPlan<EstimateCostResponse>) {
    const methodName = p.toString();
    if (methodName === "requestSponsorship") {
      return (request) => ({
        execute: async ({
          signal, transport,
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
          return unwrapRpcResponse(response);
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
          return address(unwrapRpcResponse(response).feePayer);
        },
      });
    }
    if (methodName === "estimateSponsorCost") {
      return (request: SponsorshipRequest) => ({
        execute: async ({
          signal,
          transport,
        }: {
          signal?: AbortSignal;
          transport: RpcTransport;
        }) => {
          const response = (await transport({
            payload: createRpcMessage({
              methodName: "zd_estimateSponsorCost",
              params: request,
            }),
            signal,
          })) as RpcResponse<EstimateCostResponse>;
          return unwrapRpcResponse(response);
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

// Custom transport that reads JSON-RPC error bodies on non-200 responses.
// @solana/kit's default transport throws on non-200 before reading the body,
// which loses the JSON-RPC error details (simulation logs, error codes, etc.).
function createSponsorshipTransport(url: string): RpcTransport {
  return async <TResponse>({ payload, signal }: Parameters<RpcTransport>[0]): Promise<TResponse> => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    return await response.json() as TResponse;
  };
}

// RPC client creation
export function createSponsorshipRpc(config: SponsorshipConfig) {
  return createRpc({
    api: sponsorshipRpcApi,
    transport: createSponsorshipTransport(config.endpoint),
  });
}

// Set sponsor fee payer function
export async function setTransactionMessageSponsorFeePayer<
  TMessage extends TransactionMessage,
>(
  rpc: ReturnType<typeof createSponsorshipRpc>,
  message: TMessage
): Promise<TMessage & ITransactionMessageWithFeePayer<string>> {
  // Get the fee payer address from the RPC
  const feePayer = await rpc.getFeePayer().send();

  // Return the message with the fee payer set
  return {
    ...message,
    feePayer: address(feePayer),
  } as unknown as TMessage & ITransactionMessageWithFeePayer<string>;
}

// Set sponsor fee payer function with noop signer
export async function setTransactionMessageSponsorFeePayerNoopSigner<
  TMessage extends TransactionMessage,
>(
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

// Estimate sponsor cost function
export async function estimateSponsorCost(
  rpc: ReturnType<typeof createSponsorshipRpc>,
  message: Transaction
): Promise<EstimateCostResponse> {
  const encodedMessage = getBase64EncodedWireTransaction(message);
  return rpc.estimateSponsorCost([encodedMessage]).send();
}

// Main sponsorship function
export async function sponsorTransaction(
  rpc: ReturnType<typeof createSponsorshipRpc>,
  message: Transaction
): Promise<Transaction> {
  // Encode the message to base64
  const encodedMessage = getBase64EncodedWireTransaction(message);

  // Send sponsorship request
  const response = await rpc
    .requestSponsorship([encodedMessage])
    .send();
  const signature = getBase58Encoder().encode(response.signature);

  return {
    ...message,
    signatures: Object.freeze({
      ...message.signatures,
      [address(response.feePayer)]: signature,
    }),
  };
}
