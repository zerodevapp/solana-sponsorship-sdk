import {
  address,
  createRpcMessage,
  getBase64EncodedWireTransaction,
  type Address,
  type Base64EncodedWireTransaction,
  type Transaction,
} from "@solana/kit";

export type SponsorshipRequest = [message: Base64EncodedWireTransaction];

export type SponsorshipResponse = {
  signature: string;
  feePayer: string;
  signedTransaction: Base64EncodedWireTransaction;
  feeLamports: number;
};

export type LegacySponsorshipResponse = {
  signature: string;
  feePayer: string;
  fee?: number;
  message?: Base64EncodedWireTransaction;
};

export type SponsorshipMode = "sign-only" | "legacy-broadcast";
const SPONSOR_UPSTREAM_UNAVAILABLE = -32007;

export type GetFeePayerResponse = {
  feePayer: Address;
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
  error?: RpcError | string;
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

export class SponsorshipUnavailable extends Error {
  constructor(readonly cause: unknown) {
    super("The fee-only signer response is unavailable");
    this.name = "SponsorshipUnavailable";
  }
}

function unwrapRpcResponse<T>(response: RpcResponse<T>): T {
  if (response.error) {
    const rpcError: RpcError = typeof response.error === "string"
      ? { code: -1, message: response.error }
      : response.error;
    throw new SponsorshipError(rpcError);
  }
  return response.result as T;
}

type SponsorshipRpcResult = SponsorshipResponse | LegacySponsorshipResponse;

export interface SponsorshipApi<TResult extends SponsorshipRpcResult = SponsorshipResponse> {
  requestSponsorship(request: SponsorshipRequest): TResult;
  getFeePayer(): Address;
}

type RequestOptions = { abortSignal?: AbortSignal };

export interface SponsorshipRpcRequest<TResponse> {
  send(options?: RequestOptions): Promise<TResponse>;
}

export interface SponsorshipRpc<TResult extends SponsorshipRpcResult = SponsorshipRpcResult> {
  requestSponsorship(request: SponsorshipRequest): SponsorshipRpcRequest<TResult>;
  getFeePayer(): SponsorshipRpcRequest<Address>;
}

export interface SponsorshipConfig {
  endpoint: string;
  mode?: SponsorshipMode;
}

function validateSponsorshipResponse(
  result: SponsorshipRpcResult,
  mode: SponsorshipMode,
): SponsorshipRpcResult {
  const hasIdentity = result && typeof result === "object" &&
    typeof result.signature === "string" && result.signature.length > 0 &&
    typeof result.feePayer === "string" && result.feePayer.length > 0;

  if (hasIdentity && mode === "sign-only" &&
    "signedTransaction" in result && !("message" in result) && !("fee" in result) &&
    typeof result.signedTransaction === "string" && result.signedTransaction.length > 0 &&
    Number.isSafeInteger(result.feeLamports) && result.feeLamports >= 0) {
    return result;
  }

  if (hasIdentity && mode === "legacy-broadcast" &&
    !("signedTransaction" in result) && !("feeLamports" in result) &&
    (result.message === undefined || (typeof result.message === "string" && result.message.length > 0)) &&
    (result.fee === undefined || (Number.isSafeInteger(result.fee) && result.fee >= 0))) {
    return result;
  }

  throw new Error(`Invalid sponsorship response for ${mode} deployment`);
}

export function createSponsorshipRpc(
  config: SponsorshipConfig & { mode: "sign-only" },
): SponsorshipRpc<SponsorshipResponse>;
export function createSponsorshipRpc(
  config: SponsorshipConfig & { mode?: "legacy-broadcast" },
): SponsorshipRpc<LegacySponsorshipResponse>;
export function createSponsorshipRpc(config: SponsorshipConfig): SponsorshipRpc;
export function createSponsorshipRpc({
  endpoint,
  mode = "legacy-broadcast",
}: SponsorshipConfig): SponsorshipRpc {
  const request = async <T>(
    methodName: string,
    params: SponsorshipRequest | [],
    options?: RequestOptions,
  ): Promise<T> => {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(createRpcMessage({ methodName, params })),
        signal: options?.abortSignal,
      });
      return unwrapRpcResponse(await response.json() as RpcResponse<T>);
    } catch (error) {
      if (mode === "sign-only" &&
        (!(error instanceof SponsorshipError) || error.code === SPONSOR_UPSTREAM_UNAVAILABLE)) {
        throw new SponsorshipUnavailable(error);
      }
      throw error;
    }
  };

  return {
    requestSponsorship: (params) => ({
      send: async (options) => validateSponsorshipResponse(
        await request("zd_sponsorSolanaTransaction", params, options),
        mode,
      ),
    }),
    getFeePayer: () => ({
      send: async (options) => address(
        (await request<GetFeePayerResponse>("zd_getFeePayer", [], options)).feePayer,
      ),
    }),
  };
}

export async function sponsorTransaction<TResult extends SponsorshipRpcResult>(
  rpc: SponsorshipRpc<TResult>,
  transaction: Transaction,
): Promise<TResult> {
  const encodedTransaction = getBase64EncodedWireTransaction(transaction);
  return rpc.requestSponsorship([encodedTransaction]).send();
}

export function requireLegacySponsorship(mode: SponsorshipMode, operation: string): void {
  if (mode !== "legacy-broadcast") {
    throw new Error(`${operation} requires a legacy-broadcast sponsorship deployment`);
  }
}
