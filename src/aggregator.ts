import type { DebateResult, Opinion, PortfolioState, Signal } from "./types.js";

export type AggregatorInput = {
  directionOpinions: Opinion[];
  portfolio: PortfolioState;
  proposedTradeUsd: number;
  vetoed: boolean;
  vetoReason?: string;
  weights: {
    marketStructure: number;
    liquidity: number;
  };
};

const WEIGHT_KEY: Record<string, keyof AggregatorInput["weights"]> = {
  MarketStructureAnalyst: "marketStructure",
  LiquidityAnalyst: "liquidity",
};

export function aggregate(input: AggregatorInput): DebateResult {
  const {
    directionOpinions,
    portfolio,
    proposedTradeUsd,
    vetoed,
    vetoReason,
    weights,
  } = input;

  const effective = directionOpinions.filter((o) => o.confidence > 0);
  if (effective.length === 0) {
    return {
      opinions: directionOpinions,
      portfolio,
      consensus: "HOLD",
      consensusConfidence: 0,
      proposedTradeUsd,
      vetoed: vetoed || true,
      vetoReason: vetoReason ?? "no analyst opinions available",
    };
  }

  const totalEffectiveWeight = effective.reduce((s, o) => {
    const key = WEIGHT_KEY[o.agent];
    return s + (key ? weights[key] : 0);
  }, 0);

  if (totalEffectiveWeight <= 0) {
    return {
      opinions: directionOpinions,
      portfolio,
      consensus: "HOLD",
      consensusConfidence: 0,
      proposedTradeUsd,
      vetoed,
      vetoReason: vetoReason ?? "no weighted agents active",
    };
  }

  const votes: Record<Signal, number> = { BUY: 0, SELL: 0, HOLD: 0 };
  for (const op of effective) {
    const key = WEIGHT_KEY[op.agent];
    if (!key) continue;
    const w = weights[key] / totalEffectiveWeight;
    votes[op.signal] += w;
  }

  let consensus: Signal = "HOLD";
  let maxVote = 0;
  for (const sig of ["BUY", "SELL", "HOLD"] as Signal[]) {
    if (votes[sig] > maxVote) {
      maxVote = votes[sig];
      consensus = sig;
    }
  }
  if (maxVote <= 0.5) consensus = "HOLD";

  const matching = effective.filter((o) => o.signal === consensus);
  const matchingWeightSum = matching.reduce((s, o) => {
    const key = WEIGHT_KEY[o.agent];
    return s + (key ? weights[key] : 0);
  }, 0);
  const consensusConfidence =
    matchingWeightSum > 0
      ? matching.reduce((s, o) => {
          const key = WEIGHT_KEY[o.agent];
          const w = key ? weights[key] : 0;
          return s + o.confidence * w;
        }, 0) / matchingWeightSum
      : 0;

  return {
    opinions: directionOpinions,
    portfolio,
    consensus,
    consensusConfidence,
    proposedTradeUsd,
    vetoed,
    vetoReason,
  };
}
