import "dotenv/config";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRuntimeConfig } from "./config.js";
import { marketStructureAnalyst } from "./agents/market-structure.js";
import { liquidityAnalyst } from "./agents/liquidity.js";
import { portfolioRiskManager } from "./agents/risk-manager.js";
import { aggregate } from "./aggregator.js";
import { execute } from "./executor.js";
import { render } from "./renderer.js";
import { createElsaClient } from "./x402/client.js";
import { getAccount } from "./wallet.js";
import type { ExecutionTrace, ProfileSummary } from "./types.js";

const here = dirname(fileURLToPath(import.meta.url));
const decisionsPath = resolve(here, "..", "decisions.jsonl");

let running = false;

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

async function runOnce(): Promise<void> {
  if (running) {
    console.log("previous cycle still running, skipping tick");
    return;
  }
  running = true;
  const startedAt = Date.now();
  try {
    const { profile, runtime: cfg } = loadRuntimeConfig();
    const summary: ProfileSummary = {
      userId: profile.userId,
      riskLevel: profile.riskLevel,
      capitalUsd: profile.capitalUsd,
      targetEthPct: profile.targetAllocation.ethPct,
    };

    const account = getAccount();
    const elsa = createElsaClient();
    const lastRebalanceTs = loadLastRebalanceTs();

    // Market Structure is free (on-chain only), runs in parallel with the
    // paid agents. Liquidity and RM both use x402 so they run sequentially
    // to avoid nonce collisions in the x402-axios interceptor.
    const msPromise = marketStructureAnalyst(cfg.marketStructure);
    const rmResult = await portfolioRiskManager(
      cfg.riskManager,
      cfg.targetAllocation,
      elsa,
      account.address,
      lastRebalanceTs,
    );
    const liqOpinion = await liquidityAnalyst(
      cfg.liquidity,
      cfg.tokenPair,
      elsa,
      account.address,
    );
    const msResult = await msPromise;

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

    // Include RM opinion for the display (it doesn't vote direction)
    debate.opinions = [msResult.opinion, liqOpinion, rmResult.opinion];

    const exec = await execute(
      debate,
      cfg.executor,
      cfg.tokenPair,
      elsa,
      account.address,
    );

    const trace: ExecutionTrace = {
      startedAt,
      endedAt: Date.now(),
      profile: summary,
      debate,
      swapQuote: exec.swapQuote,
      txHash: exec.txHash,
      x402Receipts: exec.x402Receipts ?? [],
      totalX402CostUsdc: exec.totalX402CostUsdc ?? 0,
      error: exec.error,
    };

    render(trace);
    appendFileSync(decisionsPath, JSON.stringify(trace) + "\n");
  } finally {
    running = false;
  }
}

async function main(): Promise<void> {
  const { profile, runtime } = loadRuntimeConfig();
  console.log(
    `\nstarting docket as ${profile.userId} (${profile.riskLevel}, $${profile.capitalUsd} capital, ${Math.round(profile.targetAllocation.ethPct * 100)}% ETH target)\n`,
  );
  if (runtime.trigger.mode === "manual") {
    await runOnce();
    return;
  }
  await runOnce();
  setInterval(runOnce, runtime.trigger.intervalSeconds * 1000);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
