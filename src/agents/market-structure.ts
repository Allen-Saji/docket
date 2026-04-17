import type { Opinion } from "../types.js";
import type { AgentConfig } from "../config.js";
import {
  fetchFeedDecimals,
  fetchLatestRound,
  fetchHistoricalRounds,
} from "../chainlink.js";

const MIN_SAMPLES = 4;

export async function marketStructureAnalyst(
  cfg: AgentConfig["marketStructure"],
): Promise<{ opinion: Opinion; currentEthUsd: number | null }> {
  const feed = cfg.chainlinkFeedAddress as `0x${string}`;
  try {
    const decimals = await fetchFeedDecimals(feed);
    const latest = await fetchLatestRound(feed, decimals);
    const history = await fetchHistoricalRounds(feed, latest.roundId, decimals, {
      targetCount: cfg.windowRounds,
      maxScan: cfg.windowRounds * 50,
    });

    const sample = [latest, ...history.filter((r) => r.roundId !== latest.roundId)];
    const prices = sample.map((r) => r.price);

    if (prices.length < MIN_SAMPLES) {
      return {
        opinion: {
          agent: "MarketStructureAnalyst",
          signal: "HOLD",
          confidence: 0,
          reasoning: `Only ${prices.length} rounds available, need at least ${MIN_SAMPLES}. Signal unavailable.`,
          derivation: { samples: prices.length, reason: "insufficient_data" },
          x402ReceiptId: null,
          timestamp: Date.now(),
        },
        currentEthUsd: latest.price,
      };
    }

    const mu = prices.reduce((s, p) => s + p, 0) / prices.length;
    const variance =
      prices.reduce((s, p) => s + (p - mu) ** 2, 0) / prices.length;
    const sigma = Math.sqrt(variance);
    const z = sigma > 0 ? (latest.price - mu) / sigma : 0;

    const momentumIdx = Math.min(cfg.momentumRounds, prices.length - 1);
    const pricePast = prices[momentumIdx] ?? latest.price;
    const momentumPct = ((latest.price - pricePast) / pricePast) * 100;

    let signal: "BUY" | "SELL" | "HOLD" = "HOLD";
    if (z <= cfg.buyZThreshold && momentumPct <= 0) signal = "BUY";
    else if (z >= cfg.sellZThreshold && momentumPct >= 0) signal = "SELL";

    const confidence = Math.min(100, Math.abs(z) * 40);

    const reasoning =
      signal === "BUY"
        ? `ETH $${latest.price.toFixed(2)}, z=${z.toFixed(2)} below ${cfg.buyZThreshold} band, momentum ${momentumPct.toFixed(2)}% over ${momentumIdx} rounds. Statistically oversold, still falling, mean reversion likely.`
        : signal === "SELL"
          ? `ETH $${latest.price.toFixed(2)}, z=${z.toFixed(2)} above ${cfg.sellZThreshold} band, momentum +${momentumPct.toFixed(2)}% over ${momentumIdx} rounds. Statistically overbought, still rising, exhaustion likely.`
          : `ETH $${latest.price.toFixed(2)}, z=${z.toFixed(2)} within band [${cfg.buyZThreshold}, ${cfg.sellZThreshold}]. No actionable statistical signal.`;

    return {
      opinion: {
        agent: "MarketStructureAnalyst",
        signal,
        confidence,
        reasoning,
        derivation: {
          priceNow: Number(latest.price.toFixed(2)),
          mean: Number(mu.toFixed(2)),
          sigma: Number(sigma.toFixed(2)),
          z: Number(z.toFixed(3)),
          momentumPct: Number(momentumPct.toFixed(2)),
          window: prices.length,
          feedAgeSeconds: Math.floor(Date.now() / 1000) - latest.updatedAt,
        },
        x402ReceiptId: null,
        timestamp: Date.now(),
      },
      currentEthUsd: latest.price,
    };
  } catch (err) {
    return {
      opinion: {
        agent: "MarketStructureAnalyst",
        signal: "HOLD",
        confidence: 0,
        reasoning: `signal unavailable: ${err instanceof Error ? err.message : String(err)}`,
        derivation: { error: String(err) },
        x402ReceiptId: null,
        timestamp: Date.now(),
      },
      currentEthUsd: null,
    };
  }
}
