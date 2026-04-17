import "dotenv/config";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import chalk from "chalk";
import { loadRuntimeConfig } from "../src/config.js";
import { marketStructureAnalyst } from "../src/agents/market-structure.js";
import { liquidityAnalyst } from "../src/agents/liquidity.js";
import { portfolioRiskManager } from "../src/agents/risk-manager.js";
import { aggregate } from "../src/aggregator.js";
import { execute, type ExecutorEvent } from "../src/executor.js";
import { createElsaClient } from "../src/x402/client.js";
import { getAccount } from "../src/wallet.js";
import { extractReceipt, receiptId } from "../src/x402/receipt.js";
import type { AxiosInstance, AxiosResponse } from "axios";
import type { Opinion } from "../src/types.js";

// ---------- style toolkit ----------

const W = 78;

const hr = (): string => chalk.dim("─".repeat(W));

const divider = (label: string): string => {
  const left = chalk.red.bold("═══ ");
  const tag = chalk.red.bold(label);
  const fillLen = Math.max(1, W - label.length - 8);
  const right = chalk.dim("═".repeat(fillLen));
  return left + tag + " " + right;
};

function banner(): string {
  const r = chalk.red.bold;
  const d = chalk.dim;
  const lines = [
    "",
    r("  ██████╗  ██████╗  ██████╗██╗  ██╗███████╗████████╗"),
    r("  ██╔══██╗██╔═══██╗██╔════╝██║ ██╔╝██╔════╝╚══██╔══╝"),
    r("  ██║  ██║██║   ██║██║     █████╔╝ █████╗     ██║   "),
    r("  ██║  ██║██║   ██║██║     ██╔═██╗ ██╔══╝     ██║   "),
    r("  ██████╔╝╚██████╔╝╚██████╗██║  ██╗███████╗   ██║   "),
    r("  ╚═════╝  ╚═════╝  ╚═════╝╚═╝  ╚═╝╚══════╝   ╚═╝   "),
    "",
    d("  three specialists  ·  one decision  ·  full math"),
    "",
  ];
  return lines.join("\n");
}

const LABEL_W = 18;

function kv(label: string, value: string, valueColor = chalk.cyan): string {
  return "  " + chalk.dim(label.padEnd(LABEL_W)) + valueColor(value);
}

function bullet(s: string, color = chalk.dim): string {
  return color("  ├─ ") + s;
}

function bulletEnd(s: string, color = chalk.dim): string {
  return color("  └─ ") + s;
}

function tick(): string {
  return chalk.green("✓");
}

function cross(): string {
  return chalk.red("✗");
}

function arrow(): string {
  return chalk.red("▶");
}

function shortHash(h: string | null | undefined, len = 10): string {
  if (!h) return chalk.dim("(none)");
  if (h.length <= len + 3) return chalk.blue(h);
  return chalk.blue(h.slice(0, len) + "…");
}

function money(n: number): string {
  return `$${n.toFixed(n < 1 ? 3 : 2)}`;
}

function pct(n: number, digits = 2): string {
  return `${n.toFixed(digits)}%`;
}

function colorSignal(sig: "BUY" | "SELL" | "HOLD"): string {
  if (sig === "BUY") return chalk.green.bold(sig);
  if (sig === "SELL") return chalk.red.bold(sig);
  return chalk.yellow.bold(sig);
}

function log(s = ""): void {
  console.log(s);
}

// ---------- x402 traffic tracker ----------

type CallLog = {
  path: string;
  status: number;
  receipt: string | null;
  estCostUsdc: number;
};

function installTracker(elsa: AxiosInstance): { calls: CallLog[] } {
  const calls: CallLog[] = [];
  const seenReceipts = new Set<string>();
  elsa.interceptors.response.use((res: AxiosResponse) => {
    const r = extractReceipt(res);
    const rid = receiptId(r);
    // x402-axios often surfaces both the initial 402 response and the paid
    // retry through the same axios interceptor. Dedupe on receipt id so a
    // single logical paid call is counted once.
    if (rid && seenReceipts.has(rid)) return res;
    if (rid) seenReceipts.add(rid);
    const path = res.config.url ?? "";
    const cost = estimateCost(path);
    calls.push({
      path,
      status: res.status,
      receipt: rid,
      estCostUsdc: cost,
    });
    return res;
  });
  return { calls };
}

function estimateCost(path: string): number {
  if (path.includes("get_balances")) return 0.01;
  if (path.includes("get_swap_quote")) return 0.01;
  if (path.includes("execute_swap")) return 0.02;
  if (path.includes("get_transaction_status")) return 0.001;
  if (path.includes("submit_transaction_hash")) return 0.005;
  return 0.001;
}

// ---------- agent log blocks ----------

function renderDerivation(op: Opinion): void {
  for (const [k, v] of Object.entries(op.derivation)) {
    log(kv(k, String(v)));
  }
}

function renderOpinionFooter(op: Opinion): void {
  const sig = colorSignal(op.signal);
  log("");
  log(
    "  " +
      chalk.dim("opinion".padEnd(LABEL_W)) +
      sig +
      chalk.dim(`   confidence ${Math.round(op.confidence)}`),
  );
  if (op.x402ReceiptId) {
    log(kv("receipt", op.x402ReceiptId.slice(0, 14) + "…", chalk.blue));
  }
  log("");
  log(chalk.dim("  " + wrap(op.reasoning, W - 4).join("\n  ")));
}

function renderDecisionBlock(
  title: string,
  lines: Array<{ rule: string; matched: boolean }>,
  evaluation: string,
  signal: "BUY" | "SELL" | "HOLD",
): void {
  log("  " + chalk.dim.underline(title));
  for (const l of lines) {
    const marker = l.matched ? chalk.green.bold("  →") : chalk.dim("   ·");
    const color = l.matched ? chalk.green : chalk.dim;
    log("  " + marker + "  " + color(l.rule));
  }
  log("");
  log(
    kv(
      "evaluation",
      evaluation + "  →  " + colorSignal(signal),
      chalk.white,
    ),
  );
}

function renderGate(
  name: string,
  check: string,
  pass: boolean,
): void {
  const mark = pass ? chalk.green("✓") : chalk.red("✗");
  const color = pass ? chalk.white : chalk.red;
  log(
    "  " +
      chalk.dim("gate".padEnd(6)) +
      chalk.dim(name.padEnd(14)) +
      color(check.padEnd(34)) +
      "  " +
      mark,
  );
}

function wrap(text: string, width: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if ((line + " " + w).trim().length > width) {
      if (line) lines.push(line);
      line = w;
    } else {
      line = line ? line + " " + w : w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// ---------- main demo ----------

const here = dirname(fileURLToPath(import.meta.url));
const decisionsPath = resolve(here, "..", "decisions.jsonl");

function loadLastRebalanceTs(): number | null {
  if (!existsSync(decisionsPath)) return null;
  try {
    const lines = readFileSync(decisionsPath, "utf-8")
      .trim()
      .split("\n")
      .filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      const obj = JSON.parse(lines[i]!);
      if (obj.txHash && obj.endedAt) {
        return Math.floor(Number(obj.endedAt) / 1000);
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function main(): Promise<void> {
  log(banner());

  const dryRun = process.argv.includes("--dry");
  const forceMode = process.argv.includes("--force");

  const { profile, runtime: cfg } = loadRuntimeConfig();
  const account = getAccount();
  const elsa = createElsaClient();
  const tracker = installTracker(elsa);
  const startedAt = Date.now();
  const lastRebalanceTs = loadLastRebalanceTs();

  // --- Session header
  log(divider("SESSION"));
  log(kv("profile", `${profile.userId} · ${profile.riskLevel}`));
  log(
    kv(
      "capital",
      `$${profile.capitalUsd}  target ${Math.round(profile.targetAllocation.ethPct * 100)}% ETH`,
    ),
  );
  log(kv("network", "Base mainnet · https://x402-api.heyelsa.ai"));
  log(kv("wallet", account.address));
  log(kv("tokens", `${cfg.tokenPair.from} ↔ ${cfg.tokenPair.to}`));
  if (forceMode) {
    log(
      kv(
        "mode",
        chalk.yellow.bold("FORCE") +
          chalk.dim(
            "  consensus threshold bypassed. RM drift direction wins. RM veto still honored.",
          ),
        chalk.white,
      ),
    );
  }
  if (dryRun) {
    log(
      kv(
        "mode",
        chalk.yellow.bold("DRY") +
          chalk.dim("  agents run live. Executor skipped. No swap, no gas."),
        chalk.white,
      ),
    );
  }
  log("");

  // --- Phase 1: Market Structure
  log(divider("PHASE 1 · MARKET STRUCTURE ANALYST"));
  log(kv("canon", "Statistical mean reversion (Bollinger / Thorp stat arb)"));
  log(kv("data", `Chainlink ETH/USD · ${cfg.marketStructure.windowRounds} rounds`));
  log(kv("bands", `z-buy ≤ ${cfg.marketStructure.buyZThreshold}  z-sell ≥ ${cfg.marketStructure.sellZThreshold}`));
  log(bullet(chalk.dim("querying on-chain feed (free)") + " " + arrow()));
  const msStart = Date.now();
  const msResult = await marketStructureAnalyst(cfg.marketStructure);
  log(bulletEnd(chalk.dim(`feed read in ${Date.now() - msStart}ms`) + "  " + tick()));
  log("");
  renderDerivation(msResult.opinion);
  log("");

  // Decision block
  {
    const z = Number(msResult.opinion.derivation.z ?? NaN);
    const m = Number(msResult.opinion.derivation.momentumPct ?? NaN);
    const hasData = Number.isFinite(z) && Number.isFinite(m);
    if (hasData) {
      const buyMatch =
        z <= cfg.marketStructure.buyZThreshold && m <= 0;
      const sellMatch =
        z >= cfg.marketStructure.sellZThreshold && m >= 0;
      const holdMatch = !buyMatch && !sellMatch;
      renderDecisionBlock(
        "rules",
        [
          {
            rule: `z ≤ ${cfg.marketStructure.buyZThreshold} AND momentum ≤ 0  →  BUY  (oversold, still falling)`,
            matched: buyMatch,
          },
          {
            rule: `z ≥ ${cfg.marketStructure.sellZThreshold} AND momentum ≥ 0  →  SELL (overbought, still rising)`,
            matched: sellMatch,
          },
          {
            rule: `otherwise  →  HOLD (within ${cfg.marketStructure.buyZThreshold}..${cfg.marketStructure.sellZThreshold} band)`,
            matched: holdMatch,
          },
        ],
        `z=${z.toFixed(2)}  momentum=${m.toFixed(2)}%`,
        msResult.opinion.signal,
      );
    } else {
      log(kv("rules", "z-score math, skipped (insufficient data)", chalk.dim));
    }
  }
  renderOpinionFooter(msResult.opinion);
  log("");

  // --- Phase 2: Risk Manager (early so we know portfolio state)
  log(divider("PHASE 2 · PORTFOLIO RISK MANAGER"));
  log(kv("canon", "Threshold-band rebalancing to constant-mix (Perold–Sharpe 1988)"));
  log(kv("data", "Elsa x402 · wallet balances on Base"));
  log(bullet(chalk.cyan("get_balances ") + arrow()));
  const rmStart = Date.now();
  const rmResult = await portfolioRiskManager(
    cfg.riskManager,
    cfg.targetAllocation,
    elsa,
    account.address,
    lastRebalanceTs,
  );
  const rmCall = tracker.calls[tracker.calls.length - 1];
  log(
    bulletEnd(
      `status ${rmCall?.status ?? "?"}  receipt ${shortHash(rmCall?.receipt ?? null, 12)}  cost ${chalk.yellow(money(rmCall?.estCostUsdc ?? 0))}`,
    ),
  );
  log("");
  log(kv("USDC", money(rmResult.portfolio.usdcUsd) + chalk.dim(` (${pct(((rmResult.portfolio.usdcUsd / (rmResult.portfolio.totalUsd || 1)) * 100))})`)));
  log(kv("ETH + WETH", money(rmResult.portfolio.ethUsd) + chalk.dim(` (${pct(rmResult.portfolio.ethPct * 100)})`)));
  log(kv("total", money(rmResult.portfolio.totalUsd)));
  log(kv("drift", pct(rmResult.portfolio.driftPct) + chalk.dim(` vs ${pct(cfg.riskManager.driftThresholdPct, 0)} threshold`)));
  log("");

  // Explicit gate checklist — each rule evaluated with a pass/fail marker.
  const port = rmResult.portfolio;
  const gateTotalNonZero = port.totalUsd >= 0.01;
  const gateReserve = port.usdcUsd >= cfg.riskManager.minUsdcReserve;
  const gateDrift = port.driftPct >= cfg.riskManager.driftThresholdPct;
  const cooldownOk =
    port.secondsSinceLastRebalance === null ||
    port.secondsSinceLastRebalance >= cfg.riskManager.cooldownSeconds;
  const postEthPct = port.targetEthPct;
  const postUsdcPct = 1 - postEthPct;
  const gateCap =
    Math.max(postEthPct, postUsdcPct) <= cfg.riskManager.maxPositionPct / 100;

  renderGate(
    "wallet",
    `$${port.totalUsd.toFixed(2)} ≥ $0.01`,
    gateTotalNonZero,
  );
  renderGate(
    "reserve",
    `$${port.usdcUsd.toFixed(2)} ≥ $${cfg.riskManager.minUsdcReserve.toFixed(2)}`,
    gateReserve,
  );
  renderGate(
    "drift",
    `${port.driftPct.toFixed(2)}% ≥ ${cfg.riskManager.driftThresholdPct}%`,
    gateDrift,
  );
  renderGate(
    "cooldown",
    port.secondsSinceLastRebalance === null
      ? "fresh (no prior cycle)"
      : `${port.secondsSinceLastRebalance}s ≥ ${cfg.riskManager.cooldownSeconds}s`,
    cooldownOk,
  );
  renderGate(
    "position cap",
    `post-trade max ${Math.round(Math.max(postEthPct, postUsdcPct) * 100)}% ≤ ${cfg.riskManager.maxPositionPct}%`,
    gateCap,
  );
  log("");

  const vetoMark = rmResult.vetoed
    ? chalk.red.bold("✗ VETO")
    : chalk.green.bold("✓ CLEAR");
  log(
    kv(
      "verdict",
      vetoMark +
        (rmResult.vetoReason ? chalk.dim(`  ${rmResult.vetoReason}`) : ""),
      chalk.white,
    ),
  );
  if (!rmResult.vetoed) {
    const delta = port.targetEthPct - port.ethPct;
    log(
      kv(
        "proposed size",
        `|${delta.toFixed(3)}| × $${port.totalUsd.toFixed(2)}  =  ${chalk.cyan(money(rmResult.proposedTradeUsd))}  ${chalk.dim("USDC → WETH")}`,
      ),
    );
  }
  log("");

  // --- Phase 3: Liquidity
  log(divider("PHASE 3 · LIQUIDITY ANALYST"));
  log(kv("canon", "Kyle's Lambda / price-impact elasticity (Kyle 1985)"));
  log(kv("data", `Elsa x402 · ${cfg.liquidity.probeSizesUsdc.length} probe quotes (sequential)`));
  log(kv("trigger", `elasticity ≥ ${cfg.liquidity.elasticityThreshold}`));
  const liqCallsBefore = tracker.calls.length;
  log(bullet(chalk.cyan(`probing sizes [${cfg.liquidity.probeSizesUsdc.map((s) => "$" + s).join(", ")}] `) + arrow()));
  const liqStart = Date.now();
  const liqOpinion = await liquidityAnalyst(
    cfg.liquidity,
    cfg.tokenPair,
    elsa,
    account.address,
  );
  const liqCalls = tracker.calls.slice(liqCallsBefore);
  for (const c of liqCalls) {
    log(bullet(`${chalk.dim("quote")}  status ${c.status}  receipt ${shortHash(c.receipt, 10)}  cost ${chalk.yellow(money(c.estCostUsdc))}`));
  }
  log(bulletEnd(chalk.dim(`elasticity computed in ${Date.now() - liqStart}ms`) + "  " + tick()));
  log("");
  renderDerivation(liqOpinion);
  log("");

  // Decision block
  {
    const e = Number(liqOpinion.derivation.elasticity ?? NaN);
    if (Number.isFinite(e)) {
      const thinBook = e >= cfg.liquidity.elasticityThreshold;
      renderDecisionBlock(
        "rules",
        [
          {
            rule: `elasticity ≥ ${cfg.liquidity.elasticityThreshold}  →  BUY (thin book, forced sellers, contrarian)`,
            matched: thinBook,
          },
          {
            rule: `elasticity < ${cfg.liquidity.elasticityThreshold}  →  HOLD (normal liquidity, no asymmetry)`,
            matched: !thinBook,
          },
        ],
        `elasticity=${e.toFixed(3)}  ${thinBook ? "≥" : "<"}  ${cfg.liquidity.elasticityThreshold}`,
        liqOpinion.signal,
      );
    } else {
      log(kv("rules", "elasticity math, skipped (probes failed)", chalk.dim));
    }
  }
  renderOpinionFooter(liqOpinion);
  log("");

  // --- Debate
  log(divider("DEBATE · AGGREGATOR"));
  const debate = aggregate({
    directionOpinions: [msResult.opinion, liqOpinion],
    portfolio: rmResult.portfolio,
    proposedTradeUsd: rmResult.proposedTradeUsd,
    vetoed: rmResult.vetoed,
    vetoReason: rmResult.vetoReason,
    weights: {
      marketStructure: cfg.marketStructure.weight,
      liquidity: cfg.liquidity.weight,
    },
  });
  debate.opinions = [msResult.opinion, liqOpinion, rmResult.opinion];
  log(kv("weights", `MS ${cfg.marketStructure.weight}  LIQ ${cfg.liquidity.weight}  RM ${cfg.riskManager.weight} (veto only, no direction vote)`));
  log("");

  // Show each vote contribution as an arithmetic row
  const voteRows: Array<[string, number, "BUY" | "SELL" | "HOLD", number]> = [
    [
      "MS",
      cfg.marketStructure.weight,
      msResult.opinion.signal,
      msResult.opinion.confidence,
    ],
    ["LIQ", cfg.liquidity.weight, liqOpinion.signal, liqOpinion.confidence],
  ];
  for (const [name, w, sig, conf] of voteRows) {
    const contribution = w * (conf / 100);
    log(
      "  " +
        chalk.dim(name.padEnd(LABEL_W)) +
        `weight ${chalk.cyan(w.toFixed(2))}  ×  conf ${chalk.cyan(conf.toFixed(0))}%  =  ${chalk.yellow(contribution.toFixed(3))}  →  ${colorSignal(sig)}`,
    );
  }
  log("");

  // Vote totals by signal
  let buyW = 0,
    sellW = 0,
    holdW = 0;
  const totalW = cfg.marketStructure.weight + cfg.liquidity.weight;
  const effective = [msResult.opinion, liqOpinion].filter((o) => o.confidence > 0);
  const effectiveW = effective.reduce(
    (s, o) =>
      s +
      (o.agent === "MarketStructureAnalyst"
        ? cfg.marketStructure.weight
        : cfg.liquidity.weight),
    0,
  );
  if (effectiveW > 0) {
    for (const o of effective) {
      const w =
        (o.agent === "MarketStructureAnalyst"
          ? cfg.marketStructure.weight
          : cfg.liquidity.weight) / effectiveW;
      if (o.signal === "BUY") buyW += w;
      else if (o.signal === "SELL") sellW += w;
      else holdW += w;
    }
  }
  const fmtVote = (label: string, w: number): string => {
    const bar = "█".repeat(Math.round(w * 20));
    return (
      chalk.dim(label.padEnd(6)) +
      chalk.cyan(w.toFixed(3).padStart(6)) +
      "  " +
      chalk.red(bar)
    );
  };
  log(kv("normalized", "vote weights (effective / no-opinion bypassed)", chalk.dim));
  log("  " + " ".repeat(LABEL_W - 2) + fmtVote("BUY", buyW));
  log("  " + " ".repeat(LABEL_W - 2) + fmtVote("SELL", sellW));
  log("  " + " ".repeat(LABEL_W - 2) + fmtVote("HOLD", holdW));
  log("");
  log(
    kv(
      "consensus",
      colorSignal(debate.consensus) +
        chalk.dim(`   weighted confidence ${Math.round(debate.consensusConfidence)}`),
    ),
  );
  log(
    kv(
      "threshold",
      `${cfg.executor.consensusThreshold}% to execute  ${debate.consensusConfidence >= cfg.executor.consensusThreshold ? chalk.green("✓ clears") : chalk.yellow("✗ below")}`,
    ),
  );
  log(kv("total weight", `MS+LIQ = ${totalW.toFixed(2)}  (effective ${effectiveW.toFixed(2)})`, chalk.dim));
  log("");

  // --- Verdict
  log(divider("VERDICT"));
  if (debate.vetoed && rmResult.vetoed) {
    // Real RM veto.
    log(chalk.red.bold("  " + cross() + " RISK MANAGER VETO"));
    log(kv("reason", rmResult.vetoReason ?? "(none given)", chalk.white));
  } else if (debate.vetoed) {
    // Aggregator fell back to veto because no analyst produced an effective
    // opinion. Not an RM override.
    log(chalk.yellow.bold("  " + arrow() + " HOLD"));
    log(kv("reason", debate.vetoReason ?? "no effective analyst opinions", chalk.dim));
  } else if (debate.consensus === "HOLD") {
    log(chalk.yellow.bold("  " + arrow() + " HOLD"));
    log(kv("reason", "no actionable consensus this cycle", chalk.dim));
  } else if (debate.consensusConfidence < cfg.executor.consensusThreshold) {
    log(chalk.yellow.bold("  " + arrow() + " HOLD (below confidence threshold)"));
    log(
      kv(
        "reason",
        `${Math.round(debate.consensusConfidence)}% < ${cfg.executor.consensusThreshold}%`,
        chalk.dim,
      ),
    );
  } else if (debate.proposedTradeUsd <= 0) {
    log(chalk.yellow.bold("  " + arrow() + " HOLD (proposed size zero)"));
  } else {
    log(chalk.green.bold(`  ${tick()} EXECUTE  ${colorSignal(debate.consensus)}  ${money(debate.proposedTradeUsd)}  USDC → WETH`));
  }
  log("");

  // --- Force mode override
  // Bypasses consensus threshold and HOLD fallback. Direction comes from the
  // Risk Manager's drift sign (under-target → BUY, over-target → SELL). RM
  // veto is always honored, even in force mode.
  if (forceMode && !debate.vetoed && rmResult.proposedTradeUsd > 0) {
    const delta = rmResult.portfolio.targetEthPct - rmResult.portfolio.ethPct;
    const forcedDir: "BUY" | "SELL" = delta >= 0 ? "BUY" : "SELL";
    log(divider("FORCE OVERRIDE"));
    log(
      kv(
        "reason",
        "consensus threshold bypassed for demo",
        chalk.yellow,
      ),
    );
    log(
      kv(
        "direction",
        `drift delta ${delta.toFixed(3)}  →  ${colorSignal(forcedDir)}`,
        chalk.white,
      ),
    );
    log(
      kv(
        "size",
        `${money(rmResult.proposedTradeUsd)}  from Risk Manager drift calc`,
        chalk.cyan,
      ),
    );
    log("");
    debate.consensus = forcedDir;
    debate.consensusConfidence = 100;
  }

  // --- Execution
  const willExecute =
    !debate.vetoed &&
    debate.consensus !== "HOLD" &&
    debate.consensusConfidence >= cfg.executor.consensusThreshold &&
    debate.proposedTradeUsd > 0;

  let exec: Awaited<ReturnType<typeof execute>> = {};
  if (willExecute && !dryRun) {
    log(divider("EXECUTION · ELSA PIPELINE"));
    exec = await execute(
      debate,
      cfg.executor,
      cfg.tokenPair,
      elsa,
      account.address,
      { onEvent: (e) => renderExecEvent(e) },
    );
    log("");
  } else if (willExecute && dryRun) {
    log(divider("EXECUTION"));
    log(chalk.yellow("  --dry flag set. Would have fired a real swap. Skipping."));
    log("");
  } else {
    log(divider("EXECUTION"));
    log(chalk.dim("  (skipped — verdict is HOLD or vetoed)"));
    log("");
  }

  // --- Summary
  log(divider("SUMMARY"));
  const totalCost = tracker.calls.reduce((s, c) => s + c.estCostUsdc, 0);
  log(kv("x402 calls", String(tracker.calls.length)));
  log(kv("x402 cost", money(totalCost) + chalk.dim(" USDC (estimate)")));
  log(kv("receipts", String(tracker.calls.filter((c) => c.receipt).length) + chalk.dim(" signed")));
  if (exec.txHash) {
    log(kv("swap tx", exec.txHash, chalk.blue));
    log(kv("basescan", `https://basescan.org/tx/${exec.txHash}`, chalk.blue));
  }
  if (exec.error) {
    log(kv("note", exec.error, chalk.yellow));
  }
  log(hr());
  log("");

  // Plain-English conclusion: why each agent voted the way it did and
  // what action (or inaction) the pipeline took.
  renderConclusion({
    msOp: msResult.opinion,
    liqOp: liqOpinion,
    rm: {
      opinion: rmResult.opinion,
      portfolio: rmResult.portfolio,
      proposedTradeUsd: rmResult.proposedTradeUsd,
      vetoed: rmResult.vetoed,
      vetoReason: rmResult.vetoReason,
    },
    debate,
    exec,
    cfg,
    forceMode,
    dryRun,
  });

  // Persist this cycle so the cooldown gate sees it next time.
  if (exec.txHash) {
    const trace = {
      startedAt,
      endedAt: Date.now(),
      profile: {
        userId: profile.userId,
        riskLevel: profile.riskLevel,
        capitalUsd: profile.capitalUsd,
        targetEthPct: profile.targetAllocation.ethPct,
      },
      debate,
      swapQuote: exec.swapQuote,
      txHash: exec.txHash,
      x402Receipts: exec.x402Receipts ?? [],
      totalX402CostUsdc: exec.totalX402CostUsdc ?? totalCost,
    };
    appendFileSync(decisionsPath, JSON.stringify(trace) + "\n");
  }
}

function wrapPara(text: string, width = W - 2): string {
  return wrap(text, width).join("\n  ");
}

type ConclusionInput = {
  msOp: Opinion;
  liqOp: Opinion;
  rm: {
    opinion: Opinion;
    portfolio: import("../src/types.js").PortfolioState;
    proposedTradeUsd: number;
    vetoed: boolean;
    vetoReason?: string;
  };
  debate: import("../src/types.js").DebateResult;
  exec: Partial<import("../src/types.js").ExecutionTrace>;
  cfg: ReturnType<typeof loadRuntimeConfig>["runtime"];
  forceMode: boolean;
  dryRun: boolean;
};

function narrateMS(
  op: Opinion,
  cfg: ConclusionInput["cfg"]["marketStructure"],
): string {
  const d = op.derivation as Record<string, number | string>;
  if (d.reason === "insufficient_data" || d.error) {
    return "Market Structure couldn't pull enough Chainlink rounds to run the statistics this cycle and sat out.";
  }
  const price = Number(d.priceNow);
  const z = Number(d.z);
  const m = Number(d.momentumPct);
  const band = `[${cfg.buyZThreshold}, ${cfg.sellZThreshold}]`;
  if (op.signal === "BUY") {
    return `Market Structure saw ETH at $${price.toFixed(2)} sitting ${Math.abs(z).toFixed(2)} sigma below the rolling mean with ${m.toFixed(2)}% momentum. That's an oversold mean-reversion setup, so it voted BUY with ${Math.round(op.confidence)}% confidence.`;
  }
  if (op.signal === "SELL") {
    return `Market Structure saw ETH at $${price.toFixed(2)} sitting ${z.toFixed(2)} sigma above the rolling mean with positive ${m.toFixed(2)}% momentum. Overbought territory, so it voted SELL with ${Math.round(op.confidence)}% confidence.`;
  }
  return `Market Structure saw ETH at $${price.toFixed(2)} with a z-score of ${z.toFixed(2)}, well inside the ${band} band. No statistical edge, so it voted HOLD.`;
}

function narrateLiq(
  op: Opinion,
  cfg: ConclusionInput["cfg"]["liquidity"],
): string {
  const d = op.derivation as Record<string, number | string>;
  if (d.error) {
    return "Liquidity's probes failed this cycle, so it couldn't produce a signal.";
  }
  const e = Number(d.elasticity);
  if (op.signal === "BUY") {
    return `Liquidity probed the Elsa order book at ${cfg.probeSizesUsdc.length} sizes and came back with elasticity ${e.toFixed(2)} — above the ${cfg.elasticityThreshold} threshold. Super-linear impact suggests forced sellers. Contrarian BUY with ${Math.round(op.confidence)}% confidence.`;
  }
  return `Liquidity probed the Elsa order book at ${cfg.probeSizesUsdc.length} sizes and measured elasticity ${e.toFixed(2)}, below the ${cfg.elasticityThreshold} threshold. Book is healthy, no forced-seller pattern. HOLD.`;
}

function narrateRM(rm: ConclusionInput["rm"]): string {
  const p = rm.portfolio;
  const usdcPct = p.totalUsd > 0 ? (p.usdcUsd / p.totalUsd) * 100 : 0;
  const ethPct = p.ethPct * 100;
  const targetPct = p.targetEthPct * 100;
  const base = `Your portfolio is $${p.totalUsd.toFixed(2)} split ${Math.round(usdcPct)}% USDC / ${Math.round(ethPct)}% ETH against a ${Math.round(targetPct)}% ETH target, drift ${p.driftPct.toFixed(1)}%.`;
  if (rm.vetoed) {
    return `${base} The Risk Manager vetoed this cycle: ${rm.vetoReason ?? "gate failed"}.`;
  }
  return `${base} All five gates cleared (wallet, reserve, drift, cooldown, position cap), so the Risk Manager would have allowed a $${rm.proposedTradeUsd.toFixed(2)} rebalance if the analysts had agreed to one.`;
}

function narrateOutcome(input: ConclusionInput): string {
  const { debate, exec, rm, forceMode, dryRun } = input;
  const swapped = !!exec.txHash;

  if (rm.vetoed) {
    return `Nothing happened. The Risk Manager's veto overrides any direction signal. No quote, no swap, no gas. The next cycle will re-check every gate from scratch.`;
  }

  if (swapped) {
    const from = debate.consensus === "BUY" ? "USDC" : "WETH";
    const to = debate.consensus === "BUY" ? "WETH" : "USDC";
    const forcedNote = forceMode
      ? " The consensus threshold was bypassed by --force, but the Risk Manager veto was still live — every gate had to pass for this to fire."
      : "";
    return `The swap fired: $${debate.proposedTradeUsd.toFixed(2)} of ${from} moved into ${to} on Base. Elsa's pipeline gave us an approve transaction first, then the swap itself. Both were signed locally with viem, broadcast to Base, and their hashes submitted back to Elsa. Pipeline settled cleanly.${forcedNote} Your portfolio is now closer to the target allocation, and every step is auditable on Basescan.`;
  }

  if (dryRun) {
    return `This was a dry run. The agents ran live (which is why you see real x402 receipts), but the executor was skipped — no quote, no approve, no swap, no gas. Run without --dry to fire.`;
  }

  if (debate.vetoed) {
    return `The cycle ended HOLD because neither analyst produced an effective opinion. The Risk Manager was willing to trade, but with both direction agents sitting out there was no consensus to act on. No swap fired. The next cycle runs when either signal breaks out of its neutral band.`;
  }

  if (debate.consensus === "HOLD") {
    return `Both analysts voted HOLD, so the consensus was HOLD. The Risk Manager was willing, but direction has to come from the analysts. No swap fired. Your portfolio is unchanged.`;
  }

  const confidencePct = Math.round(debate.consensusConfidence);
  const threshold = input.cfg.executor.consensusThreshold;
  if (confidencePct < threshold) {
    return `The consensus direction was ${debate.consensus}, but weighted confidence was only ${confidencePct}% — below the ${threshold}% threshold required to execute. No swap fired. This is the filter catching a weak signal before it costs you anything.`;
  }

  return `Consensus ${debate.consensus} cleared the ${threshold}% threshold but the executor returned no tx hash. Check the summary note above for the reason.`;
}

function renderConclusion(input: ConclusionInput): void {
  log(divider("IN PLAIN ENGLISH"));
  log("");
  log("  " + wrapPara(narrateMS(input.msOp, input.cfg.marketStructure)));
  log("");
  log("  " + wrapPara(narrateLiq(input.liqOp, input.cfg.liquidity)));
  log("");
  log("  " + wrapPara(narrateRM(input.rm)));
  log("");
  log("  " + chalk.bold(wrapPara(narrateOutcome(input))));
  log("");
  log(hr());
  log("");
}

function renderExecEvent(e: ExecutorEvent): void {
  switch (e.kind) {
    case "quote_requested":
      log(bullet(chalk.cyan("get_swap_quote ") + `@ $${e.amountUsd} USDC ` + arrow()));
      return;
    case "quote_received":
      log(
        bullet(
          chalk.dim("quote") +
            `  impact ${pct(e.priceImpactPct)}  out ${chalk.cyan(e.amountOut)} WETH  receipt ${shortHash(e.receiptId, 10)}`,
        ),
      );
      return;
    case "swap_submitted":
      log(
        bullet(
          chalk.cyan("execute_swap  ") +
            `pipeline ${chalk.magenta(e.pipelineId.slice(0, 10) + "…")}  receipt ${shortHash(e.receiptId, 10)}  ${tick()}`,
        ),
      );
      return;
    case "status_polled": {
      const snap = e.tasks
        .map((t) => {
          const cc = t.status === "success" || t.status === "completed"
            ? chalk.green
            : t.status === "sign_pending"
              ? chalk.yellow
              : chalk.dim;
          return `${t.type}=${cc(t.status)}`;
        })
        .join("  ");
      log(bullet(chalk.dim("poll  ") + snap));
      return;
    }
    case "task_signing":
      log(
        bullet(
          chalk.cyan(`sign ${e.taskType}`) +
            `  gas ${e.gas.toString()}  to ${chalk.dim(e.to.slice(0, 10) + "…")}`,
        ),
      );
      return;
    case "task_broadcast":
      log(
        bullet(
          chalk.dim("broadcast  ") +
            shortHash(e.txHash, 14) +
            chalk.dim(`  basescan.org/tx/${e.txHash.slice(0, 10)}…`),
        ),
      );
      return;
    case "task_submitted":
      log(
        bullet(
          chalk.dim("submit_transaction_hash  ") +
            `receipt ${shortHash(e.receiptId, 10)}  ${tick()}`,
        ),
      );
      return;
    case "pipeline_completed":
      log(
        bulletEnd(
          chalk.green.bold(`pipeline completed  `) +
            chalk.dim(`elapsed ${(e.elapsedMs / 1000).toFixed(1)}s`) +
            (e.finalTxHash ? "  swap tx " + shortHash(e.finalTxHash, 12) : ""),
        ),
      );
      return;
    case "pipeline_failed":
      log(bulletEnd(chalk.red.bold("pipeline failed  ") + chalk.red(e.reason)));
      return;
  }
}

main().catch((err) => {
  console.error("\n" + chalk.red.bold("[fatal]"), err instanceof Error ? err.message : err);
  if (err?.response?.data) console.error(JSON.stringify(err.response.data, null, 2));
  process.exit(1);
});
