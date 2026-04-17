import chalk from "chalk";
import type { ExecutionTrace, Opinion, Signal } from "./types.js";

function colorize(sig: Signal): (s: string) => string {
  if (sig === "BUY") return chalk.green.bold;
  if (sig === "SELL") return chalk.red.bold;
  return chalk.yellow;
}

function ts(epochMs: number): string {
  const d = new Date(epochMs);
  return d.toTimeString().slice(0, 8);
}

const RULE = chalk.dim("─".repeat(72));
const LABEL_WIDTH = 20;

function renderHeader(trace: ExecutionTrace): void {
  const p = trace.profile;
  console.log(RULE);
  console.log(
    chalk.bold.red("DOCKET") +
      chalk.dim(
        `  ·  ${p.userId}  ·  ${p.riskLevel.toUpperCase()}  ·  $${p.capitalUsd} capital  ·  target ${Math.round(p.targetEthPct * 100)}% ETH`,
      ),
  );
  console.log(RULE);
  console.log();
}

function renderOpinion(op: Opinion): void {
  const agentName = op.agent.replace(/Analyst$|Manager$/, (s) => ` ${s}`).trim();
  console.log(
    chalk.dim(`[${ts(op.timestamp)}]`) +
      " " +
      chalk.bold(agentName.toUpperCase()),
  );
  for (const [k, v] of Object.entries(op.derivation)) {
    console.log(`  ${chalk.dim(k.padEnd(LABEL_WIDTH))} ${chalk.cyan(String(v))}`);
  }
  const sig = colorize(op.signal);
  console.log(
    `  ${chalk.dim("opinion".padEnd(LABEL_WIDTH))} ${sig(op.signal)}  ${chalk.dim(`confidence ${Math.round(op.confidence)}`)}`,
  );
  if (op.x402ReceiptId) {
    console.log(
      `  ${chalk.dim("x402 receipt".padEnd(LABEL_WIDTH))} ${chalk.blue(op.x402ReceiptId.slice(0, 12) + "...")}`,
    );
  }
  console.log(chalk.dim("  " + op.reasoning));
  console.log();
}

function renderVerdict(trace: ExecutionTrace): void {
  console.log(RULE);
  if (trace.debate.vetoed) {
    console.log(chalk.red.bold("VERDICT: VETO"));
    console.log(chalk.dim("reason: ") + chalk.white(trace.debate.vetoReason ?? "—"));
  } else {
    const sig = colorize(trace.debate.consensus);
    console.log(
      `VERDICT: ${sig(trace.debate.consensus)}  ${chalk.dim(`weighted confidence ${Math.round(trace.debate.consensusConfidence)}`)}`,
    );
    if (trace.debate.proposedTradeUsd > 0) {
      console.log(
        chalk.dim("proposed size: ") +
          chalk.cyan(`$${trace.debate.proposedTradeUsd.toFixed(2)}`),
      );
    }
  }

  if (trace.txHash) {
    console.log(
      chalk.dim("tx: ") + chalk.blue(`https://basescan.org/tx/${trace.txHash}`),
    );
  }
  if (trace.x402Receipts.length > 0) {
    console.log(
      chalk.dim(
        `${trace.x402Receipts.length} x402 receipts · $${trace.totalX402CostUsdc.toFixed(3)} spent this cycle`,
      ),
    );
  }
  if (trace.error) {
    console.log(chalk.red.bold("note: ") + chalk.red(trace.error));
  }
  console.log(RULE);
  console.log();
}

export function render(trace: ExecutionTrace): void {
  renderHeader(trace);
  for (const op of trace.debate.opinions) {
    renderOpinion(op);
  }
  renderVerdict(trace);
}
