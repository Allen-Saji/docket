import type { AxiosInstance } from "axios";
import type { Opinion } from "../types.js";
import type { AgentConfig } from "../config.js";
import { extractReceipt, receiptId } from "../x402/receipt.js";

type Probe = {
  sizeUsdc: number;
  impactPct: number;
  estimatedOut: number;
  receiptId: string | null;
};

export async function liquidityAnalyst(
  cfg: AgentConfig["liquidity"],
  tokenPair: AgentConfig["tokenPair"],
  elsa: AxiosInstance,
  walletAddress: `0x${string}`,
): Promise<Opinion> {
  const usdc =
    process.env.USDC_ADDRESS ?? "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const weth =
    process.env.WETH_ADDRESS ?? "0x4200000000000000000000000000000000000006";

  const fromToken = tokenPair.from === "USDC" ? usdc : weth;
  const toToken = tokenPair.to === "WETH" ? weth : usdc;

  try {
    // Serialized probes. x402-axios signs EIP-3009 authorizations with a
    // nonce derived from wallet state; running quotes in parallel causes
    // nonce collisions and spurious 402s. Sequential is slower but correct.
    const probes: Probe[] = [];
    for (const size of cfg.probeSizesUsdc) {
      const res = await elsa.post("/api/get_swap_quote", {
        from_chain: "base",
        from_token: fromToken,
        from_amount: String(size),
        to_chain: "base",
        to_token: toToken,
        wallet_address: walletAddress,
        slippage: 1.0,
      });
      const quote = (res.data.quote as unknown[] | undefined) ?? [];
      const swap = (quote as Array<Record<string, unknown>>).find(
        (q) => q.action_type === "swap",
      ) as { estimate?: Record<string, unknown> } | undefined;
      const estimate = swap?.estimate ?? {};
      const impact = Number(estimate.price_impact ?? 0);
      const out = Number(estimate.to_amount ?? 0);
      const receipt = extractReceipt(res);
      probes.push({
        sizeUsdc: size,
        impactPct: impact,
        estimatedOut: out,
        receiptId: receiptId(receipt),
      });
    }

    const sorted = [...probes].sort((a, b) => a.sizeUsdc - b.sizeUsdc);
    const small = sorted[0]!;
    const large = sorted[sorted.length - 1]!;

    const sizeRatio = large.sizeUsdc / small.sizeUsdc;
    const impactRatio = large.impactPct / Math.max(small.impactPct, 0.0001);
    const elasticity = impactRatio / sizeRatio;

    let signal: "BUY" | "SELL" | "HOLD" = "HOLD";
    let confidence = 0;

    if (elasticity >= cfg.elasticityThreshold) {
      signal = "BUY";
      confidence = Math.min(100, (elasticity / cfg.elasticityThreshold) * 50);
    }

    const firstReceipt = probes.find((p) => p.receiptId)?.receiptId ?? null;

    const reasoning =
      signal === "BUY"
        ? `Probed $${small.sizeUsdc}→$${large.sizeUsdc}. Impact ${small.impactPct}%→${large.impactPct}%. Elasticity ${elasticity.toFixed(2)} ≥ ${cfg.elasticityThreshold}: book is thin, forced-selling pattern, contrarian BUY.`
        : `Probed $${small.sizeUsdc}→$${large.sizeUsdc}. Impact ${small.impactPct}%→${large.impactPct}%. Elasticity ${elasticity.toFixed(2)} < ${cfg.elasticityThreshold}: book in normal band, no asymmetry to trade.`;

    return {
      agent: "LiquidityAnalyst",
      signal,
      confidence,
      reasoning,
      derivation: {
        smallSize: small.sizeUsdc,
        smallImpactPct: small.impactPct,
        largeSize: large.sizeUsdc,
        largeImpactPct: large.impactPct,
        sizeRatio: Number(sizeRatio.toFixed(1)),
        impactRatio: Number(impactRatio.toFixed(2)),
        elasticity: Number(elasticity.toFixed(3)),
      },
      x402ReceiptId: firstReceipt,
      timestamp: Date.now(),
    };
  } catch (err) {
    return {
      agent: "LiquidityAnalyst",
      signal: "HOLD",
      confidence: 0,
      reasoning: `signal unavailable: ${err instanceof Error ? err.message : String(err)}`,
      derivation: { error: String(err) },
      x402ReceiptId: null,
      timestamp: Date.now(),
    };
  }
}
