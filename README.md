# Docket

> Three specialists. One decision. Full math.

Autonomous portfolio rebalancing on Base that shows its work. Three specialist
agents debate every trade. Every agent call is a paid x402 request. Every
decision is an audit trail of receipts you can click through to Basescan.

Built for the **Elsa Agentic Hyperthon**, Track 3 (Base Auto-Trader).

- **Live**: [docket.allensaji.dev](https://docket.allensaji.dev)
- **Engine**: this repo
- **Landing page**: [Allen-Saji/docket-web](https://github.com/Allen-Saji/docket-web)
- **Chain**: Base mainnet
- **Execution**: [Elsa](https://heyelsa.ai) x402 swap API
- **Payments**: [x402](https://x402.org) (HTTP-native agent payments over USDC)
- **Oracle**: Chainlink ETH/USD

---

## The problem

Crypto portfolio management is a part-time job you didn't sign up for.

You pick a target allocation — say 50% ETH, 50% USDC. The market moves. The
ratio drifts. Every couple of hours you check your wallet, eyeball the chart,
and decide whether it is worth paying gas to rebalance. You repeat this
forever. The cognitive load is constant even when you are not trading.

The alternative so far is handing your key to an autonomous trading bot.
That works until the bot loses money and you have no idea why. The bot tells
you what it did. It does not tell you why.

Neither option is actually passive.

## What Docket does

Docket is the third option: **autonomous rebalancing that shows its work.**

You set your target allocation once. Three specialist agents watch the
market and your portfolio in real time. They debate every rebalance with
explicit rules, audited data, and paid messages. A trade only fires when
the math says so.

The agents do the watching. You don't.

**What that means concretely**:

- Every number used by every agent is tied to a paper or a threshold you can
  inspect in `config.json`. No black-box heuristics.
- Every agent call is a paid x402 request whose receipt is a real USDC
  transfer on Base. You can audit the payment flow itself, not just the
  trading outcome.
- The Risk Manager enforces hard gates before any trade. Reserve floor,
  drift minimum, cooldown, position cap. Any gate failure kills the cycle.
  The Risk Manager cannot be overruled by the direction agents.
- Trade execution runs through Elsa's swap pipeline: approve + swap signed
  locally with viem, broadcast to Base, hash submitted back. Every step is
  streamed to the terminal in real time and logged to Basescan.

## What is shipped today

- Three agent modules running live on Base mainnet.
- Full x402 payment integration via Elsa's swap API.
- Real approve + swap pipeline (tested end-to-end, [example tx](https://basescan.org/tx/0x7cea918d18a629a3def1a2dc5393862efd9956ddcbc061178f3b501111f28b5b)).
- Rich terminal demo showing every decision step (`pnpm demo`).
- Plain-English "why it decided what it did" summary at the end of every run.
- Landing page deployed at [docket.allensaji.dev](https://docket.allensaji.dev).

---

## How it works

```
                   +-------------------------+
                   |  runtime config (JSON)  |
                   |  thresholds + weights   |
                   +-----------+-------------+
                               |
                               v
+-------------+   +---------------------------+
| Chainlink   +-->|  Market Structure         |--+
| ETH/USD     |   |  (z-score mean reversion) |  |
+-------------+   +---------------------------+  |
                                                 |
+-------------+   +---------------------------+  |   +----------------+
|  Elsa x402  +-->|  Liquidity                |--+-->|   Aggregator    |
|  /quote     |   |  (Kyle's Lambda)          |  |   |   weighted vote |
+-------------+   +---------------------------+  |   |   + RM veto     |
                                                 |   +--------+--------+
+-------------+   +---------------------------+  |            |
|  Elsa x402  +-->|  Portfolio Risk Manager   |--+            v
|  /balances  |   |  (threshold-band gates)   |       +----------------+
+-------------+   +---------------------------+       |   Executor      |
                                                      |   Elsa pipeline |
                                                      +--------+--------+
                                                               |
                                                      +--------v--------+
                                                      |  Base mainnet   |
                                                      |  approve + swap |
                                                      +-----------------+
```

Three specialists produce structured **Opinions**. The aggregator combines
them with configurable weights. The Risk Manager sits outside the direction
vote but holds an unconditional veto. If consensus clears the confidence
threshold and every gate passes, the executor drives Elsa's swap pipeline:
signs each task locally with viem, broadcasts to Base, and submits the tx
hash back.

---

## The three specialists

### 01 Market Structure Analyst

Reads 20 rounds from the Chainlink ETH/USD feed on Base. Computes rolling
mean, standard deviation, z-score, and a 10-round momentum.

**Canon**: statistical mean reversion. Bollinger Bands and Thorp-era stat arb
compressed into a single-asset rule.

**Rule**:
```
z <= -1.5 AND momentum <= 0   -> BUY   (oversold, still falling)
z >=  1.5 AND momentum >= 0   -> SELL  (overbought, still rising)
otherwise                     -> HOLD
```

**Cost**: on-chain oracle reads only. Free. No x402 calls.

### 02 Liquidity Analyst

Probes the Elsa swap quote API at three USDC sizes (default `[0.1, 0.5, 0.9]`).
Each probe is a paid x402 call that returns a slippage estimate. The agent
fits a slippage curve and computes **elasticity** = impact ratio / size ratio.

**Canon**: [Kyle's Lambda (1985)](https://www.jstor.org/stable/1913210),
market-microstructure literature on price-impact elasticity. A linear book
has elasticity around 1; super-linear impact signals a thin book or forced
sellers.

**Rule**:
```
elasticity >= 1.5   -> BUY   (contrarian, thin book)
elasticity <  1.5   -> HOLD  (normal liquidity)
```

**Cost**: N paid x402 quote calls per probe sweep (default 3). Sequential,
not parallel, to avoid nonce collisions in the x402-axios interceptor.

### 03 Portfolio Risk Manager

Reads live wallet balances via Elsa and enforces a checklist of gates before
any trade can execute.

**Canon**: threshold-band rebalancing toward constant-mix
([Perold & Sharpe 1988](https://www.stanford.edu/~wfsharpe/art/dap/dap.html)).
Yale-endowment style allocation, drift-triggered rather than calendar-based.

**Gates**:

| Gate | Check |
|---|---|
| Wallet  | `totalUsd >= $0.01` |
| Reserve | `usdcUsd >= minUsdcReserve` |
| Drift   | `driftPct >= driftThresholdPct` |
| Cooldown | `secondsSinceLastRebalance >= cooldownSeconds` |
| Position cap | post-trade max allocation `<= maxPositionPct` |

**Trade size**: `|targetEthPct - currentEthPct| * totalUsd`.

**Veto**: any gate failure kills the cycle before execution. RM holds this
power unconditionally; no analyst can override it.

**Cost**: 1 paid x402 `get_balances` call per cycle.

---

## Demo

One-shot cycle with rich terminal output:

```bash
pnpm demo                # honest cycle, executes only if consensus passes
pnpm demo --dry          # agents run live, executor skipped (~$0.04 x402)
pnpm demo --force        # bypass consensus threshold, use RM drift direction
pnpm demo --force --dry  # full verbose preview, no swap
```

**Screenshots** from a real run on Base mainnet:

![DOCKET banner, session header, and Market Structure phase with z-score derivation and decision rules](docs/screenshots/demo-banner.png)
*Opening banner, session header, and Phase 1 — Market Structure Analyst. Derivation block shows the full z-score math. Rules are explicit and the matched branch gets a green arrow. Evaluation line ties the numbers to the verdict.*

![Risk Manager gate checklist with all five gates passing](docs/screenshots/demo-gates.png)
*Phase 2 — Portfolio Risk Manager. Every gate evaluated individually with a pass mark. Proposed trade size shown as explicit arithmetic: |drift| × total portfolio.*

![Verdict, summary, and plain-English conclusion paragraph](docs/screenshots/demo-conclusion.png)
*Verdict, x402 summary, and the plain-English conclusion. The last paragraph translates the full cycle back into natural language so a non-developer can read what happened and why.*

**Sample output as text** (abridged, HOLD outcome):

```
═══ PHASE 1 · MARKET STRUCTURE ANALYST ═══
  canon    Statistical mean reversion (Bollinger / Thorp stat arb)
  data     Chainlink ETH/USD · 20 rounds
  bands    z-buy <= -1.5  z-sell >= 1.5
  ...
  z         -0.88
  momentumPct 0.12

  rules
     ·  z <= -1.5 AND momentum <= 0  ->  BUY  (oversold)
     ·  z >=  1.5 AND momentum >=  0 ->  SELL (overbought)
    ->  otherwise                    ->  HOLD (within band)

  evaluation   z=-0.88  momentum=0.12%  ->  HOLD

═══ PHASE 2 · PORTFOLIO RISK MANAGER ═══
  gate  wallet        $6.80 >= $0.01                       ✓
  gate  reserve       $5.18 >= $1.00                       ✓
  gate  drift         25.70% >= 3%                         ✓
  gate  cooldown      fresh (no prior cycle)               ✓
  gate  position cap  post-trade max 50% <= 80%            ✓

  verdict        ✓ CLEAR
  proposed size  |0.257| × $6.80  =  $1.75  USDC -> WETH
  ...

═══ IN PLAIN ENGLISH ═══
  Market Structure saw ETH at $2340.65 with a z-score of -0.88, well
  inside the [-1.5, 1.5] band. No statistical edge, so it voted HOLD.

  Liquidity probed the Elsa order book at 3 sizes and measured elasticity
  0.02, below the 1.5 threshold. Book is healthy, no forced-seller pattern.

  Your portfolio is $6.80 split 76% USDC / 24% ETH against a 50% ETH target,
  drift 25.7%. All five gates cleared, so the Risk Manager would have
  allowed a $1.75 rebalance if the analysts had agreed to one.

  Both analysts voted HOLD, so the consensus was HOLD. The Risk Manager was
  willing, but direction has to come from the analysts. No swap fired.
```

When execution fires (honest BUY/SELL consensus or `--force`), the demo
streams every x402 call, every pending task, the local viem signing, the
broadcast tx hashes, and the final Basescan links.

---

## Setup

Prereqs: Node 20+, pnpm 9+, a Base-mainnet-funded wallet.

```bash
pnpm install
cp .env.example .env
# edit .env with your PRIVATE_KEY and ADDRESS
```

**Required env**:

| Var | Purpose | Default |
|---|---|---|
| `PRIVATE_KEY` | viem signer key | required |
| `ADDRESS` | your wallet address | required |
| `ELSA_API_URL` | Elsa x402 endpoint | `https://x402-api.heyelsa.ai` |
| `RPC_URL` | Base mainnet RPC | `https://mainnet.base.org` |
| `CHAIN_ID` | | `8453` (Base) |
| `USDC_ADDRESS` | Base USDC | `0x8335...2913` |
| `WETH_ADDRESS` | Base WETH | `0x4200...0006` |

**Minimum funding for a clean demo cycle**:

- ~$5 USDC (covers x402 fees + a ~$2 rebalance trade + post-trade reserve)
- ~0.0005 ETH for Base gas (~$1.50, enough for many test runs)

---

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Run one cycle via `src/index.ts` (production path) |
| `pnpm demo` | Run the demo with rich terminal output |
| `pnpm demo --dry` | Demo without firing the executor |
| `pnpm demo --force` | Demo, bypass consensus threshold, direction from RM drift |
| `pnpm test` | Aggregator + renderer unit tests |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm show-profile` | Print the loaded user profile and compiled AgentConfig |
| `pnpm validate-receipt` | Hour-0 x402 receipt probe (one paid call, prints receipt shape) |
| `pnpm validate-chainlink` | Probe the Chainlink feed, preview what MS would compute |

Additional one-off utilities in `scripts/`:

- `scripts/probe-balances.ts` — `elsa.post('/api/get_balances')`, dumps raw response
- `scripts/test-swap.ts` — standalone swap test, finds Elsa's min size and fires one
- `scripts/resume-pipeline.ts` — take a pipeline_id and finish signing pending tasks
- `scripts/inspect-pipeline.ts` — dump raw status for a pipeline_id (debugging)
- `scripts/demo.ts` — the cinematic terminal demo (see above)

---

## Architecture

```
src/
  index.ts            pipeline entrypoint (production)
  types.ts            Opinion, DebateResult, ExecutionTrace, Signal, PortfolioState
  config.ts           zod loader for config.json + profile.json -> AgentConfig
  profile.ts          UserProfile risk presets (conservative / balanced / aggressive)
  wallet.ts           viem wallet + public client (Base)
  chainlink.ts        on-chain price feed reader, walks historical roundIds
  aggregator.ts       weighted voting, normalized votes, consensus, RM veto precedence
  executor.ts         Elsa swap pipeline driver with onEvent hook for demos
  renderer.ts         pure ExecutionTrace -> chalk terminal output
  agents/
    market-structure.ts   rolling z-score + momentum filter
    liquidity.ts          elasticity probe sweep
    risk-manager.ts       gate checklist + proposed size
  x402/
    client.ts         x402-axios interceptor wired to Base signer
    receipt.ts        parse base64 X-PAYMENT-RESPONSE header

scripts/
  demo.ts             cinematic terminal demo with force / dry flags
  test-swap.ts        standalone swap smoke test
  resume-pipeline.ts  resume a stalled Elsa pipeline by id
  inspect-pipeline.ts raw status dump
  probe-balances.ts   wallet-balance diagnostic
  show-profile.ts     profile and compiled config preview
  validate-receipt.ts x402 receipt shape probe
  validate-chainlink.ts Chainlink feed probe + stats preview

tests/
  aggregator.test.ts   consensus arithmetic, veto precedence, zero-weight edges
  renderer.test.ts     snapshot coverage

config.json             all thresholds, weights, probe sizes, with _rationales
profile.json            per-user capital + risk level (gitignored)
profile.example.json    committed profile template
decisions.jsonl         per-run audit trail (gitignored)
```

---

## Config rationales

Every magic number in `config.json` ships with a sibling rationale string.
Excerpt:

```json
{
  "marketStructure": {
    "windowRounds": 20,
    "buyZThreshold": -1.5,
    "sellZThreshold": 1.5,
    "weight": 0.5
  },
  "_rationales": {
    "marketStructure.windowRounds":
      "20 Chainlink rounds is roughly 20 min of data at ~1 round/min cadence.",
    "marketStructure.buyZThreshold":
      "-1.5 sigma below rolling mean is a textbook statistical oversold marker (~7% tail).",
    "riskManager.driftThresholdPct":
      "Below 3% drift, round-trip slippage + x402 + gas eats the rebalance gain.",
    "executor.consensusThreshold":
      "Don't execute unless weighted consensus is at least 60%. Filter weak signals."
  }
}
```

No number in the codebase is a magic constant.

---

## x402, receipts, and audit trail

Every paid call follows this handshake:

1. Client hits `/api/...` endpoint.
2. Server responds `402 Payment Required` with payment requirements.
3. x402-axios signs an EIP-3009 `TransferWithAuthorization` for USDC on Base.
4. Client retries with `X-PAYMENT` header containing the signed auth.
5. Server validates, submits the auth via an x402 facilitator contract,
   returns `200 OK` with `X-PAYMENT-RESPONSE` base64 header.
6. `src/x402/receipt.ts::extractReceipt` decodes the header to a typed
   `Receipt` with `transactionHash`, `network`, `payer`.

A **receipt** is the Base tx hash of a real USDC transfer. Paste any into
[basescan.org/tx/...](https://basescan.org/tx/) to audit.

**Audit trail destinations**:

| Layer | Stored where | Durability |
|---|---|---|
| Base mainnet | chain | permanent, canonical |
| `decisions.jsonl` | disk | every successful `pnpm dev` / `pnpm demo` cycle |
| `executor.ts` in-memory | RAM | per-run; logged via `onEvent` |

---

## Personalization via UserProfile

`profile.json` compiles to a full `AgentConfig` at runtime. No code edits to
tune per user:

```json
{
  "userId": "allen-demo",
  "riskLevel": "balanced",
  "capitalUsd": 100,
  "targetAllocation": { "ethPct": 0.5 }
}
```

`src/profile.ts` has presets:

- `conservative`: wider bands, higher reserve, lower position cap
- `balanced`: defaults (what ships in `config.json`)
- `aggressive`: tighter bands, lower confidence threshold, higher cap

---

## Tests

```bash
pnpm test
```

Aggregator covers: consensus arithmetic, veto precedence, weight normalization,
edge case where no analyst has an effective opinion (confidence 0). Renderer
has snapshot coverage over a representative ExecutionTrace.

---

## Future scope

What you see here is **one trading pair** and **three agents** on **one chain**.
This is the pattern; there is a long road ahead.

- **Multi-asset portfolios**. Basket rebalancing across WBTC, wstETH, LINK,
  arbitrary Base pairs. The constant-mix rebalancer generalizes trivially;
  the direction agents need per-asset z-score and elasticity views.
- **Multi-chain**. Same debate pattern on Arbitrum, Optimism, Solana. x402
  is chain-agnostic, the executor just needs per-chain swap providers.
- **Signal marketplace**. Anyone can publish an x402 agent that speaks the
  `Opinion` schema. Sentiment (Farcaster, Twitter), funding rates, on-chain
  whale flow, macro (Fed data), NLP over Discord. Users pick the specialists
  they trust and assign weights. Agents earn per call. This is the long-term
  product thesis: the debate is a market.
- **Smarter aggregation**. Bayesian posterior over disagreeing signals rather
  than weighted arithmetic. Confidence intervals instead of point estimates.
- **MEV protection**. Private mempool relays, TWAP / split-order execution,
  gas-aware submission (abort if base fee spikes mid-pipeline).
- **Live audit dashboard**. Frontend that streams every decision, every
  receipt, every tx hash as clickable Basescan links. Portfolio P&L over time,
  decomposed by which agent's signal drove each trade.
- **Persistent state**. Move `decisions.jsonl` to Postgres or SQLite with an
  indexer, so the cooldown gate and historical analysis survive restarts at
  scale.
- **Backtesting harness**. Replay historical Chainlink + on-chain liquidity
  data through the aggregator. Lets users tune their own weights before
  letting an agent move real funds.

---

## Credits

- Built on [Base](https://base.org) by [Allen Saji](https://allensaji.dev).
- Payments rail: [x402](https://x402.org) (Coinbase).
- Execution: [Elsa](https://heyelsa.ai).
- Oracle: [Chainlink](https://chain.link).
- Elsa Agentic Hyperthon, Track 3.

## License

MIT.
