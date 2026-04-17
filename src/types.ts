export type Signal = "BUY" | "SELL" | "HOLD";

export type AgentName =
  | "MarketStructureAnalyst"
  | "LiquidityAnalyst"
  | "PortfolioRiskManager";

export type Derivation = Record<string, number | string>;

export type Opinion = {
  agent: AgentName;
  signal: Signal;
  confidence: number;
  reasoning: string;
  derivation: Derivation;
  x402ReceiptId: string | null;
  timestamp: number;
};

export type SwapQuote = {
  fromToken: string;
  toToken: string;
  amountIn: string;
  expectedAmountOut: string;
  priceImpactPct: number;
  route: string[];
};

export type PortfolioState = {
  usdcUsd: number;
  ethUsd: number;
  totalUsd: number;
  ethPct: number;
  targetEthPct: number;
  driftPct: number;
  lastRebalanceTs: number | null;
  secondsSinceLastRebalance: number | null;
};

export type DebateResult = {
  opinions: Opinion[];
  portfolio: PortfolioState;
  consensus: Signal;
  consensusConfidence: number;
  proposedTradeUsd: number;
  vetoed: boolean;
  vetoReason?: string;
};

export type ProfileSummary = {
  userId: string;
  riskLevel: "conservative" | "balanced" | "aggressive";
  capitalUsd: number;
  targetEthPct: number;
};

export type ExecutionTrace = {
  startedAt: number;
  endedAt: number;
  profile: ProfileSummary;
  debate: DebateResult;
  swapQuote?: SwapQuote;
  txHash?: string;
  x402Receipts: string[];
  totalX402CostUsdc: number;
  error?: string;
};
