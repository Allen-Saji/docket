import { describe, it, expect } from "vitest";
import { aggregate } from "../src/aggregator.js";
import type { Opinion, PortfolioState, AgentName } from "../src/types.js";

const portfolio: PortfolioState = {
  usdcUsd: 50,
  ethUsd: 50,
  totalUsd: 100,
  ethPct: 0.5,
  targetEthPct: 0.5,
  driftPct: 0,
  lastRebalanceTs: null,
  secondsSinceLastRebalance: null,
};

function op(
  agent: AgentName,
  signal: Opinion["signal"],
  confidence: number,
): Opinion {
  return {
    agent,
    signal,
    confidence,
    reasoning: "",
    derivation: {},
    x402ReceiptId: null,
    timestamp: 0,
  };
}

describe("aggregator", () => {
  it("weighted BUY majority yields BUY consensus", () => {
    const r = aggregate({
      directionOpinions: [
        op("MarketStructureAnalyst", "BUY", 80),
        op("LiquidityAnalyst", "BUY", 70),
      ],
      portfolio,
      proposedTradeUsd: 10,
      vetoed: false,
      weights: { marketStructure: 0.5, liquidity: 0.3 },
    });
    expect(r.consensus).toBe("BUY");
    expect(r.consensusConfidence).toBeGreaterThan(70);
  });

  it("weighted SELL majority yields SELL consensus", () => {
    const r = aggregate({
      directionOpinions: [
        op("MarketStructureAnalyst", "SELL", 90),
        op("LiquidityAnalyst", "SELL", 60),
      ],
      portfolio,
      proposedTradeUsd: 10,
      vetoed: false,
      weights: { marketStructure: 0.5, liquidity: 0.3 },
    });
    expect(r.consensus).toBe("SELL");
  });

  it("mixed signals with 50/50 weights fall back to HOLD", () => {
    const r = aggregate({
      directionOpinions: [
        op("MarketStructureAnalyst", "BUY", 80),
        op("LiquidityAnalyst", "SELL", 80),
      ],
      portfolio,
      proposedTradeUsd: 0,
      vetoed: false,
      weights: { marketStructure: 0.5, liquidity: 0.5 },
    });
    expect(r.consensus).toBe("HOLD");
  });

  it("veto is preserved even when consensus computes", () => {
    const r = aggregate({
      directionOpinions: [
        op("MarketStructureAnalyst", "BUY", 80),
        op("LiquidityAnalyst", "BUY", 70),
      ],
      portfolio,
      proposedTradeUsd: 10,
      vetoed: true,
      vetoReason: "cooldown active",
      weights: { marketStructure: 0.5, liquidity: 0.3 },
    });
    expect(r.vetoed).toBe(true);
    expect(r.vetoReason).toBe("cooldown active");
    expect(r.consensus).toBe("BUY");
  });

  it("confidence-0 opinion is dropped and weights renormalize", () => {
    const r = aggregate({
      directionOpinions: [
        op("MarketStructureAnalyst", "BUY", 80),
        op("LiquidityAnalyst", "HOLD", 0),
      ],
      portfolio,
      proposedTradeUsd: 10,
      vetoed: false,
      weights: { marketStructure: 0.5, liquidity: 0.3 },
    });
    expect(r.consensus).toBe("BUY");
    expect(r.consensusConfidence).toBe(80);
  });

  it("confidence is weighted average of matching voters", () => {
    const r = aggregate({
      directionOpinions: [
        op("MarketStructureAnalyst", "BUY", 100),
        op("LiquidityAnalyst", "BUY", 60),
      ],
      portfolio,
      proposedTradeUsd: 10,
      vetoed: false,
      weights: { marketStructure: 0.5, liquidity: 0.3 },
    });
    expect(r.consensus).toBe("BUY");
    // normalized: MS=0.625, Liq=0.375 → 100*0.625 + 60*0.375 = 85
    expect(r.consensusConfidence).toBeCloseTo(85, 0);
  });

  it("all opinions at zero confidence yields HOLD + veto", () => {
    const r = aggregate({
      directionOpinions: [
        op("MarketStructureAnalyst", "HOLD", 0),
        op("LiquidityAnalyst", "HOLD", 0),
      ],
      portfolio,
      proposedTradeUsd: 0,
      vetoed: false,
      weights: { marketStructure: 0.5, liquidity: 0.3 },
    });
    expect(r.consensus).toBe("HOLD");
    expect(r.vetoed).toBe(true);
  });
});
