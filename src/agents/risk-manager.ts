import type { AxiosInstance } from "axios";
import type { Opinion, PortfolioState } from "../types.js";
import type { AgentConfig } from "../config.js";
import { extractReceipt, receiptId } from "../x402/receipt.js";

export type RiskManagerResult = {
  opinion: Opinion;
  portfolio: PortfolioState;
  proposedTradeUsd: number;
  vetoed: boolean;
  vetoReason?: string;
};

type RawBalance = {
  symbol?: string;
  asset?: string;
  chain?: string;
  amount?: number | string;
  balance?: number | string;
  balance_usd?: number | string;
  usd_value?: number | string;
  amount_usd?: number | string;
  token_metadata?: { symbol?: string; decimals?: number; price_usd?: number };
};

function sumUsdByAsset(balances: RawBalance[], assets: string[]): number {
  let total = 0;
  for (const b of balances) {
    const sym = (
      b.symbol ??
      b.asset ??
      b.token_metadata?.symbol ??
      ""
    ).toUpperCase();
    if (!assets.includes(sym)) continue;
    if (b.chain !== undefined && b.chain.toLowerCase() !== "base") continue;
    const v = Number(b.balance_usd ?? b.usd_value ?? b.amount_usd ?? 0);
    if (Number.isFinite(v)) total += v;
  }
  return total;
}

export async function portfolioRiskManager(
  cfg: AgentConfig["riskManager"],
  target: AgentConfig["targetAllocation"],
  elsa: AxiosInstance,
  walletAddress: `0x${string}`,
  lastRebalanceTs: number | null,
): Promise<RiskManagerResult> {
  try {
    const res = await elsa.post("/api/get_balances", {
      wallet_address: walletAddress,
    });
    const receipt = extractReceipt(res);

    const rawBalances: RawBalance[] =
      (res.data.balances as RawBalance[] | undefined) ??
      (res.data.result?.balances as RawBalance[] | undefined) ??
      (Array.isArray(res.data) ? (res.data as RawBalance[]) : []);

    const usdcUsd = sumUsdByAsset(rawBalances, ["USDC"]);
    const ethUsd = sumUsdByAsset(rawBalances, ["ETH", "WETH"]);
    const totalUsd = usdcUsd + ethUsd;

    const ethPct = totalUsd > 0 ? ethUsd / totalUsd : 0;
    const targetEthPct = target.ethPct;
    const driftPct = Math.abs(ethPct - targetEthPct) * 100;

    const nowSec = Math.floor(Date.now() / 1000);
    const elapsed = lastRebalanceTs !== null ? nowSec - lastRebalanceTs : null;

    const portfolio: PortfolioState = {
      usdcUsd,
      ethUsd,
      totalUsd,
      ethPct,
      targetEthPct,
      driftPct,
      lastRebalanceTs,
      secondsSinceLastRebalance: elapsed,
    };

    // Gates (in order of severity)
    let vetoed = false;
    let vetoReason: string | undefined;

    if (totalUsd < 0.01) {
      vetoed = true;
      vetoReason = `portfolio total $${totalUsd.toFixed(2)} — wallet essentially empty`;
    } else if (usdcUsd < cfg.minUsdcReserve) {
      vetoed = true;
      vetoReason = `USDC $${usdcUsd.toFixed(2)} below reserve floor $${cfg.minUsdcReserve.toFixed(2)}`;
    } else if (driftPct < cfg.driftThresholdPct) {
      vetoed = true;
      vetoReason = `drift ${driftPct.toFixed(2)}% below threshold ${cfg.driftThresholdPct}% — too close to target`;
    } else if (elapsed !== null && elapsed < cfg.cooldownSeconds) {
      vetoed = true;
      vetoReason = `cooldown active: ${elapsed}s elapsed, need ${cfg.cooldownSeconds}s`;
    }

    // Proposed trade size: move allocation toward target
    const deltaPct = targetEthPct - ethPct;
    const rawSize = Math.abs(deltaPct) * totalUsd;
    // Cap proposed trade so post-trade allocation doesn't exceed maxPositionPct on either side
    const maxPos = cfg.maxPositionPct / 100;
    const postEthPct = ethPct + deltaPct;
    const postUsdcPct = 1 - postEthPct;
    let proposedTradeUsd = rawSize;
    if (Math.max(postEthPct, postUsdcPct) > maxPos) {
      if (!vetoed) {
        vetoed = true;
        vetoReason = `proposed trade would push allocation past ${cfg.maxPositionPct}% cap`;
      }
      proposedTradeUsd = 0;
    }

    const reasoning = vetoed
      ? `VETO: ${vetoReason}. Portfolio $${usdcUsd.toFixed(2)} USDC + $${ethUsd.toFixed(2)} ETH = ${(ethPct * 100).toFixed(0)}% ETH (target ${(targetEthPct * 100).toFixed(0)}%).`
      : `Portfolio $${usdcUsd.toFixed(2)} USDC + $${ethUsd.toFixed(2)} ETH = ${(ethPct * 100).toFixed(0)}% ETH vs ${(targetEthPct * 100).toFixed(0)}% target. Drift ${driftPct.toFixed(2)}% > ${cfg.driftThresholdPct}%. Cooldown ${elapsed === null ? "fresh" : `${elapsed}s elapsed`}. Propose $${proposedTradeUsd.toFixed(2)} rebalance.`;

    const opinion: Opinion = {
      agent: "PortfolioRiskManager",
      signal: "HOLD",
      confidence: vetoed ? 0 : Math.min(100, driftPct * 10),
      reasoning,
      derivation: {
        usdcUsd: Number(usdcUsd.toFixed(2)),
        ethUsd: Number(ethUsd.toFixed(2)),
        totalUsd: Number(totalUsd.toFixed(2)),
        ethPct: Number((ethPct * 100).toFixed(2)),
        targetEthPct: Number((targetEthPct * 100).toFixed(2)),
        driftPct: Number(driftPct.toFixed(2)),
        proposedTradeUsd: Number(proposedTradeUsd.toFixed(2)),
        cooldownElapsed: elapsed === null ? "never" : `${elapsed}s`,
        cooldownRequired: `${cfg.cooldownSeconds}s`,
      },
      x402ReceiptId: receiptId(receipt),
      timestamp: Date.now(),
    };

    return { opinion, portfolio, proposedTradeUsd, vetoed, vetoReason };
  } catch (err) {
    return {
      opinion: {
        agent: "PortfolioRiskManager",
        signal: "HOLD",
        confidence: 0,
        reasoning: `signal unavailable: ${err instanceof Error ? err.message : String(err)}`,
        derivation: { error: String(err) },
        x402ReceiptId: null,
        timestamp: Date.now(),
      },
      portfolio: {
        usdcUsd: 0,
        ethUsd: 0,
        totalUsd: 0,
        ethPct: 0,
        targetEthPct: target.ethPct,
        driftPct: 0,
        lastRebalanceTs,
        secondsSinceLastRebalance: null,
      },
      proposedTradeUsd: 0,
      vetoed: true,
      vetoReason: "Risk Manager signal unavailable (get_balances failed)",
    };
  }
}
