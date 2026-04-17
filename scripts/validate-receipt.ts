import "dotenv/config";
import chalk from "chalk";
import { createElsaClient } from "../src/x402/client.js";
import { extractReceipt } from "../src/x402/receipt.js";

// Hour 0 probe. Makes one paid call against Elsa, dumps the full response
// (headers + body) so we lock the receipt shape before writing agent code.
//
// What we want to learn:
//   1. Which header carries the settlement receipt (X-PAYMENT-RESPONSE? other?)
//   2. Is the receipt base64-encoded JSON, or something else?
//   3. Does the settlement tx hash come back in the body, header, or both?
//   4. Does execute_swap (dry_run) response already include a final tx hash,
//      making submit_transaction_hash redundant?
//   5. End-to-end latency of a paid call.

function banner(title: string): void {
  console.log("\n" + chalk.cyan("=".repeat(72)));
  console.log(chalk.cyan.bold(title));
  console.log(chalk.cyan("=".repeat(72)));
}

type DumpResult = {
  status: number;
  headers: Record<string, unknown>;
  data: unknown;
  ms: number;
};

function printResponse(res: DumpResult): void {
  console.log(chalk.green(`STATUS: ${res.status}`));
  console.log(chalk.yellow("HEADERS:"));
  for (const [k, v] of Object.entries(res.headers)) {
    console.log(`  ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  }
  console.log(chalk.yellow("BODY:"));
  console.log(JSON.stringify(res.data, null, 2));
}

async function dump(
  label: string,
  fn: () => Promise<{ status: number; headers: Record<string, unknown>; data: unknown }>,
): Promise<DumpResult | null> {
  banner(label);
  const t0 = Date.now();
  try {
    const res = await fn();
    const ms = Date.now() - t0;
    const out: DumpResult = { ...res, ms };
    printResponse(out);
    console.log(chalk.magenta(`\nELAPSED: ${ms}ms`));
    return out;
  } catch (err: any) {
    const ms = Date.now() - t0;
    console.log(chalk.red(`ERROR after ${ms}ms: ${err.message}`));
    if (err.response) {
      console.log(chalk.red("RESPONSE STATUS:"), err.response.status);
      console.log(chalk.red("RESPONSE HEADERS:"));
      for (const [k, v] of Object.entries(err.response.headers ?? {})) {
        console.log(`  ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
      }
      console.log(chalk.red("RESPONSE BODY:"));
      console.log(JSON.stringify(err.response.data, null, 2));
    }
    return null;
  }
}

async function main(): Promise<void> {
  const address = process.env.ADDRESS;
  const usdc = process.env.USDC_ADDRESS ?? "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const weth = process.env.WETH_ADDRESS ?? "0x4200000000000000000000000000000000000006";

  console.log(chalk.bold(`\nWallet: ${address}`));
  console.log(chalk.bold(`Base URL: ${process.env.ELSA_API_URL ?? "https://x402-api.heyelsa.ai"}`));

  const elsa = createElsaClient();

  // Probe 1: cheapest paid endpoint. Proves x402 plumbing + shows receipt shape.
  const priceRes = await dump("PROBE 1: POST /api/get_token_price ($0.002)", async () => {
    const r = await elsa.post("/api/get_token_price", {
      token_address: weth,
      chain: "base",
    });
    return { status: r.status, headers: r.headers as Record<string, unknown>, data: r.data };
  });

  if (priceRes) {
    banner("RECEIPT INTERPRETATION (from probe 1)");
    const pseudoRes: any = {
      ...priceRes,
      statusText: "",
      config: {},
      request: {},
    };
    const receipt = extractReceipt(pseudoRes);
    console.log(receipt ? JSON.stringify(receipt, null, 2) : chalk.red("NO RECEIPT EXTRACTED"));
  }

  // Probe 2: swap quote. Lets us see the quote shape before Liquidity Analyst needs it.
  await dump("PROBE 2: POST /api/get_swap_quote ($0.01)", async () => {
    const r = await elsa.post("/api/get_swap_quote", {
      from_chain: "base",
      from_token: usdc,
      from_amount: "1",
      to_chain: "base",
      to_token: weth,
      wallet_address: address,
      slippage: 1.0,
    });
    return { status: r.status, headers: r.headers as Record<string, unknown>, data: r.data };
  });

  // Probe 3: execute_swap in dry_run. Shows pipeline response without burning
  // real money. Confirms whether submit_transaction_hash is needed.
  await dump("PROBE 3: POST /api/execute_swap (dry_run, $0.02)", async () => {
    const r = await elsa.post("/api/execute_swap", {
      from_chain: "base",
      from_token: usdc,
      from_amount: "1",
      to_chain: "base",
      to_token: weth,
      wallet_address: address,
      slippage: 1.0,
      dry_run: true,
    });
    return { status: r.status, headers: r.headers as Record<string, unknown>, data: r.data };
  });

  banner("DONE");
  console.log("Lock receipt/quote/pipeline shapes into src/types.ts before writing agents.");
}

main().catch((err) => {
  console.error(chalk.red("\nFATAL:"), err);
  process.exit(1);
});
