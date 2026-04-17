import type { AxiosResponse } from "axios";

// x402 servers return settlement details in the X-PAYMENT-RESPONSE header
// (base64-encoded JSON). Presence of this header on a 200 response is the
// proof-of-payment audit record we attach to Opinions.
//
// Shape confirmed empirically via scripts/validate-receipt.ts.
export type Receipt = {
  transactionHash: string | null;
  network: string | null;
  payer: string | null;
  raw: string;
};

const HEADER_CANDIDATES = [
  "x-payment-response",
  "X-PAYMENT-RESPONSE",
  "x-payment",
];

function pickHeader(res: AxiosResponse): string | null {
  const headers = res.headers as Record<string, unknown>;
  for (const name of HEADER_CANDIDATES) {
    const value = headers[name] ?? headers[name.toLowerCase()];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

export function extractReceipt(res: AxiosResponse): Receipt | null {
  const raw = pickHeader(res);
  if (!raw) return null;

  let txHash: string | null = null;
  let network: string | null = null;
  let payer: string | null = null;

  try {
    const decoded = Buffer.from(raw, "base64").toString("utf-8");
    const parsed = JSON.parse(decoded);
    txHash = parsed.transaction ?? parsed.transactionHash ?? parsed.tx_hash ?? null;
    network = parsed.network ?? parsed.chain ?? null;
    payer = parsed.payer ?? null;
  } catch {
    // Header present but not base64 JSON. Keep raw for inspection.
  }

  return { transactionHash: txHash, network, payer, raw };
}

export function receiptId(receipt: Receipt | null): string | null {
  return receipt?.transactionHash ?? null;
}
