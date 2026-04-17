# Docket

A portfolio manager that shows its work.

Three specialist agents debate every rebalance on Base:

- **Market Structure Analyst** runs a rolling z-score on a Chainlink ETH/USD feed.
- **Liquidity Analyst** probes the order book at three sizes and computes slippage elasticity.
- **Portfolio Risk Manager** enforces drift thresholds, cooldowns, and position caps. Holds veto.

Every threshold is a number with a rationale. Every agent call is a paid x402
request; every decision writes an audit trail of receipts.

Built for the Elsa Agentic Hyperthon, Track 3 (Base Auto-Trader).

Landing page: TODO after deploy.

## Setup

```bash
pnpm install
cp .env.example .env   # fill in PRIVATE_KEY, ADDRESS
```

## Run

```bash
pnpm dev                  # start the pipeline
pnpm validate-receipt     # probe a single x402 call, inspect receipt shape
pnpm test                 # aggregator + renderer tests
pnpm typecheck            # tsc --noEmit
```

## Layout

```
src/
  index.ts            pipeline trigger
  types.ts            Opinion, DebateResult, ExecutionTrace
  config.ts           load config.json with zod
  wallet.ts           viem wallet client
  x402/
    client.ts         @x402/axios interceptor setup
    receipt.ts        parse X-PAYMENT-RESPONSE header
  agents/
    market-structure.ts
    liquidity.ts
    risk-manager.ts
  aggregator.ts       weighted voting + veto
  executor.ts         Elsa swap flow
  renderer.ts         pure: ExecutionTrace -> terminal output

scripts/
  validate-receipt.ts hour 0 receipt probe

tests/
  aggregator.test.ts
  renderer.test.ts

config.json           agent weights, thresholds, risk limits
decisions.jsonl       per-run audit trail (gitignored)
```

## Architecture

See `../../Brain/Projects/docket-design.md` for the full design doc (formerly `x402-debate-swarm-design.md`).
