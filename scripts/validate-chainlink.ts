import "dotenv/config";
import chalk from "chalk";
import { loadConfig } from "../src/config.js";
import {
  fetchFeedDecimals,
  fetchLatestRound,
  fetchHistoricalRounds,
} from "../src/chainlink.js";

// Hour 0 probe. Verifies the Chainlink ETH/USD feed on Base is live,
// returns data cleanly, and we can walk historical rounds for the
// rolling window that feeds Market Structure Analyst.

function banner(title: string): void {
  console.log("\n" + chalk.cyan("=".repeat(72)));
  console.log(chalk.cyan.bold(title));
  console.log(chalk.cyan("=".repeat(72)));
}

function fmtTs(ts: number): string {
  return new Date(ts * 1000).toISOString();
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const feed = cfg.marketStructure.chainlinkFeedAddress as `0x${string}`;
  const windowRounds = cfg.marketStructure.windowRounds;

  banner(`CHAINLINK FEED: ${feed}`);

  const decimals = await fetchFeedDecimals(feed);
  console.log(`decimals: ${decimals}`);

  const latest = await fetchLatestRound(feed, decimals);
  console.log(chalk.green("\nLATEST ROUND:"));
  console.log(`  roundId:   ${latest.roundId}`);
  console.log(`  price:     $${latest.price.toFixed(2)}`);
  console.log(`  updatedAt: ${fmtTs(latest.updatedAt)}`);

  const age = Math.floor(Date.now() / 1000) - latest.updatedAt;
  console.log(`  age:       ${age}s`);
  if (age > 300) {
    console.log(
      chalk.red(`  WARNING: round is ${age}s old, feed may be stale`),
    );
  }

  banner(`HISTORICAL ROUNDS (requesting ${windowRounds})`);
  const t0 = Date.now();
  const history = await fetchHistoricalRounds(
    feed,
    latest.roundId,
    decimals,
    { targetCount: windowRounds, maxScan: windowRounds * 15 },
  );
  const ms = Date.now() - t0;

  console.log(`fetched ${history.length} of ${windowRounds} rounds in ${ms}ms`);
  console.log(
    history.length < windowRounds
      ? chalk.yellow(
          `note: ${windowRounds - history.length} rounds failed (phase boundary or missing round). OK if small.`,
        )
      : chalk.green("all requested rounds retrieved"),
  );

  console.log(chalk.yellow("\nROUND SAMPLE (head and tail):"));
  const head = history.slice(0, 3);
  const tail = history.slice(-3);
  for (const r of head) {
    console.log(`  ${r.roundId}  $${r.price.toFixed(2)}  ${fmtTs(r.updatedAt)}`);
  }
  if (history.length > 6) console.log("  ...");
  for (const r of tail) {
    console.log(`  ${r.roundId}  $${r.price.toFixed(2)}  ${fmtTs(r.updatedAt)}`);
  }

  if (history.length >= 2) {
    const prices = history.map((r) => r.price);
    const mu = prices.reduce((s, p) => s + p, 0) / prices.length;
    const variance =
      prices.reduce((s, p) => s + (p - mu) ** 2, 0) / prices.length;
    const sigma = Math.sqrt(variance);
    const z = sigma > 0 ? (latest.price - mu) / sigma : 0;

    banner("STATS PREVIEW (what Market Structure Analyst would compute)");
    console.log(`  window size:  ${history.length}`);
    console.log(`  mean:         $${mu.toFixed(2)}`);
    console.log(`  std dev:      $${sigma.toFixed(2)}`);
    console.log(`  current:      $${latest.price.toFixed(2)}`);
    console.log(
      `  z-score:      ${z >= 0 ? "+" : ""}${z.toFixed(2)}  ${chalk.dim(
        `(buy <=${cfg.marketStructure.buyZThreshold}, sell >=${cfg.marketStructure.sellZThreshold})`,
      )}`,
    );
  }

  banner("DONE");
}

main().catch((err) => {
  console.error(chalk.red("\nFATAL:"), err);
  process.exit(1);
});
