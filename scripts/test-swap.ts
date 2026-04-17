import "dotenv/config";
import { createElsaClient } from "../src/x402/client.js";
import { getAccount, getSignerClient } from "../src/wallet.js";
import { extractReceipt, receiptId } from "../src/x402/receipt.js";

type PipelineTask = {
  task_id?: string;
  id?: string;
  action_type?: string;
  type?: string;
  status?: string;
  tx_data?: {
    to?: `0x${string}`;
    data?: `0x${string}`;
    value?: string | bigint;
    gas?: string | bigint;
  };
  tx_hash?: string;
};

const USDC = process.env.USDC_ADDRESS ?? "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH = process.env.WETH_ADDRESS ?? "0x4200000000000000000000000000000000000006";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function tryQuote(elsa: ReturnType<typeof createElsaClient>, amount: string, walletAddress: `0x${string}`) {
  const res = await elsa.post("/api/get_swap_quote", {
    from_chain: "base",
    from_token: USDC,
    from_amount: amount,
    to_chain: "base",
    to_token: WETH,
    wallet_address: walletAddress,
    slippage: 1.0,
  });
  const receipt = extractReceipt(res);
  const quote = (res.data.quote as Array<Record<string, unknown>> | undefined) ?? [];
  const swap = quote.find((q) => q.action_type === "swap") as
    | { estimate?: Record<string, unknown> }
    | undefined;
  return { res, receipt, estimate: swap?.estimate };
}

async function main() {
  const elsa = createElsaClient();
  const account = getAccount();
  const signerClient = getSignerClient();
  console.log(`\n[docket] swap test`);
  console.log(`wallet: ${account.address}`);

  // Step 1: find a quote size Elsa accepts.
  const candidates = ["0.5", "1", "2"];
  let quoteAmount: string | null = null;
  let quoteEstimate: Record<string, unknown> | null = null;

  for (const amount of candidates) {
    console.log(`\n[probe] quote at $${amount} USDC...`);
    try {
      const { receipt, estimate } = await tryQuote(elsa, amount, account.address);
      console.log(`  x402 receipt: ${receiptId(receipt) ?? "(none)"}`);
      if (!estimate) {
        console.log(`  no swap estimate returned, trying next size`);
        continue;
      }
      console.log(`  from: $${amount} USDC  to: ${estimate.to_amount} WETH  impact: ${estimate.price_impact}%`);
      quoteAmount = amount;
      quoteEstimate = estimate;
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`  rejected: ${msg.slice(0, 160)}`);
    }
  }

  if (!quoteAmount || !quoteEstimate) {
    console.error(`\n[abort] none of [${candidates.join(", ")}] returned a valid quote`);
    process.exit(1);
  }

  // Step 2: confirm before firing the real swap.
  console.log(`\n[ok] minimum working size: $${quoteAmount} USDC`);
  console.log(`[fire] submitting real execute_swap at $${quoteAmount} USDC (dry_run: false)`);

  const receipts: string[] = [];
  const execRes = await elsa.post("/api/execute_swap", {
    from_chain: "base",
    from_token: USDC,
    from_amount: quoteAmount,
    to_chain: "base",
    to_token: WETH,
    wallet_address: account.address,
    slippage: 1.0,
    dry_run: false,
  });
  const er = extractReceipt(execRes);
  if (receiptId(er)) receipts.push(receiptId(er)!);

  const pipelineId =
    (execRes.data.pipeline_id as string | undefined) ??
    (execRes.data.result?.pipeline_id as string | undefined);

  if (!pipelineId) {
    console.error(`[abort] execute_swap returned no pipeline_id`);
    console.error(JSON.stringify(execRes.data, null, 2));
    process.exit(1);
  }

  console.log(`  pipeline_id: ${pipelineId}`);

  // Step 3: poll, sign pending tasks, track tx hash.
  const deadline = Date.now() + 90_000;
  const signedTaskIds = new Set<string>();
  let finalTxHash: string | undefined;

  while (Date.now() < deadline) {
    await sleep(2000);
    const statusRes = await elsa.post("/api/get_transaction_status", {
      pipeline_id: pipelineId,
    });
    const sr = extractReceipt(statusRes);
    if (receiptId(sr)) receipts.push(receiptId(sr)!);

    const pipelineStatus =
      (statusRes.data.status as string | undefined) ??
      (statusRes.data.result?.status as string | undefined);
    const tasks =
      (statusRes.data.tasks as PipelineTask[] | undefined) ??
      (statusRes.data.result?.tasks as PipelineTask[] | undefined) ??
      [];

    console.log(`  status: ${pipelineStatus}  tasks: ${tasks.length}`);

    if (pipelineStatus === "failed" || pipelineStatus === "error") {
      console.error(`[abort] pipeline ${pipelineStatus}`);
      console.error(JSON.stringify(statusRes.data, null, 2));
      process.exit(1);
    }

    if (pipelineStatus === "completed" || pipelineStatus === "success") {
      const swapTx = tasks.find(
        (t) => (t.action_type === "swap" || t.type === "swap") && t.tx_hash,
      );
      finalTxHash = swapTx?.tx_hash ?? finalTxHash;
      break;
    }

    const pending = tasks.find(
      (t) =>
        t.status === "sign_pending" &&
        t.tx_data?.to &&
        t.tx_data?.data &&
        !signedTaskIds.has(String(t.task_id ?? t.id ?? "")),
    );
    if (pending && pending.tx_data?.to && pending.tx_data.data) {
      const kind = pending.action_type ?? pending.type ?? "unknown";
      const taskKey = String(pending.task_id ?? pending.id ?? "");
      signedTaskIds.add(taskKey);
      console.log(`  signing ${kind} task ${taskKey.slice(0, 10)}...`);
      const txHash = await signerClient.sendTransaction({
        to: pending.tx_data.to,
        data: pending.tx_data.data,
        value: pending.tx_data.value ? BigInt(pending.tx_data.value.toString()) : undefined,
        gas: pending.tx_data.gas ? BigInt(pending.tx_data.gas.toString()) : undefined,
      });
      console.log(`    broadcast: ${txHash}`);
      if (kind === "swap") finalTxHash = txHash;

      const submitRes = await elsa.post("/api/submit_transaction_hash", {
        task_id: pending.task_id ?? pending.id,
        tx_hash: txHash,
        status: "submitted",
      });
      const smr = extractReceipt(submitRes);
      if (receiptId(smr)) receipts.push(receiptId(smr)!);
    }
  }

  console.log(`\n[done]`);
  console.log(`  swap tx: ${finalTxHash ?? "(none)"}`);
  if (finalTxHash) console.log(`  basescan: https://basescan.org/tx/${finalTxHash}`);
  console.log(`  x402 receipts: ${receipts.length}`);
  console.log(`  receipt ids:`);
  for (const r of receipts) console.log(`    ${r}`);
}

main().catch((err) => {
  console.error("\n[fatal]", err instanceof Error ? err.message : err);
  if (err?.response?.data) console.error(JSON.stringify(err.response.data, null, 2));
  process.exit(1);
});
