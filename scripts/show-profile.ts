import "dotenv/config";
import chalk from "chalk";
import { loadRuntimeConfig } from "../src/config.js";
import { RISK_PRESET_RATIONALE } from "../src/profile.js";

// Prints the user's profile, the preset rationale, and the compiled runtime
// thresholds side-by-side. Useful for demo: judges see that "Aggressive"
// actually means something concrete.

function banner(title: string): void {
  console.log("\n" + chalk.cyan("=".repeat(72)));
  console.log(chalk.cyan.bold(title));
  console.log(chalk.cyan("=".repeat(72)));
}

function row(label: string, value: string | number): void {
  console.log(`  ${label.padEnd(32)} ${chalk.green(String(value))}`);
}

function main(): void {
  const { profile, runtime } = loadRuntimeConfig();

  banner(`PROFILE: ${profile.userId}`);
  row("Risk level", profile.riskLevel);
  row("Capital", `$${profile.capitalUsd}`);
  row("Target ETH allocation", `${Math.round(profile.targetAllocation.ethPct * 100)}%`);
  console.log(chalk.dim(`\n  ${RISK_PRESET_RATIONALE[profile.riskLevel]}`));

  banner("COMPILED RUNTIME (what the agents will use)");
  row(
    "Market Structure: buy z-band",
    `${runtime.marketStructure.buyZThreshold}`,
  );
  row(
    "Market Structure: sell z-band",
    `${runtime.marketStructure.sellZThreshold}`,
  );
  row("Risk: cooldown", `${runtime.riskManager.cooldownSeconds}s`);
  row("Risk: drift threshold", `${runtime.riskManager.driftThresholdPct}%`);
  row("Risk: max position", `${runtime.riskManager.maxPositionPct}%`);
  row("Risk: min USDC reserve", `$${runtime.riskManager.minUsdcReserve.toFixed(2)}`);
  row(
    "Executor: consensus threshold",
    `${runtime.executor.consensusThreshold}`,
  );

  banner("OVERRIDES APPLIED");
  if (profile.overrides && Object.keys(profile.overrides).length > 0) {
    for (const [k, v] of Object.entries(profile.overrides)) {
      row(k, String(v));
    }
  } else {
    console.log(chalk.dim("  (none, using risk-level preset)"));
  }
}

main();
