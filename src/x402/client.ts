import axios, { type AxiosInstance } from "axios";
import { withPaymentInterceptor } from "x402-axios";
import { getSignerClient } from "../wallet.js";

export function createElsaClient(): AxiosInstance {
  const baseURL = process.env.ELSA_API_URL ?? "https://x402-api.heyelsa.ai";
  const raw = axios.create({ baseURL, timeout: 30_000 });
  // x402-axios 0.7.x was built against an older viem Chain type whose
  // transaction union didn't include OP Stack "deposit" txs. Runtime is fine;
  // we cast to bypass the structural type mismatch on Base mainnet.
  return withPaymentInterceptor(raw, getSignerClient() as never);
}
