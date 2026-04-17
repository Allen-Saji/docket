import "dotenv/config";
import { createElsaClient } from "../src/x402/client.js";
import { getSignerClient } from "../src/wallet.js";
import { extractReceipt, receiptId } from "../src/x402/receipt.js";

type Task = {
  task_id?: string;
  id?: string;
  action_type?: string;
  type?: string;
  status?: string;
  evm_tx_data?: {
    chain_id?: string;
    to?: `0x${string}`;
    data?: `0x${string}`;
    value?: string;
    gas?: string;
    from?: `0x${string}`;
  };
  tx_hash?: string;
  evm_tx_hash?: string;
  log?: unknown;
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function deriveStatus(tasks: Task[]): "pending" | "completed" | "failed" {
  if (tasks.length === 0) return "pending";
  if (tasks.some((t) => t.status === "failed" || t.status === "error")) return "failed";
  if (tasks.every((t) => t.status === "completed" || t.status === "success"))
    return "completed";
  return "pending";
}

async function main() {
  const pipelineId = process.argv[2];
  if (!pipelineId) {
    console.error("usage: pnpm tsx scripts/resume-pipeline.ts <pipeline_id>");
    process.exit(1);
  }

  const elsa = createElsaClient();
  const signerClient = getSignerClient();

  console.log(`[resume] pipeline ${pipelineId}`);

  const receipts: string[] = [];
  const signedTaskIds = new Set<string>();
  const taskHashes = new Map<string, string>();
  const deadline = Date.now() + 180_000;

  while (Date.now() < deadline) {
    const statusRes = await elsa.post("/api/get_transaction_status", {
      pipeline_id: pipelineId,
    });
    const sr = extractReceipt(statusRes);
    if (receiptId(sr)) receipts.push(receiptId(sr)!);

    const tasks: Task[] = (statusRes.data.status as Task[] | undefined) ?? [];
    const derived = deriveStatus(tasks);

    const snap = tasks
      .map(
        (t) =>
          `${t.action_type ?? t.type ?? "?"}=${t.status ?? "?"}`,
      )
      .join(" ");
    console.log(`  ${derived}  [${snap}]`);

    if (derived === "failed") {
      const failedTask = tasks.find((t) => t.status === "failed" || t.status === "error");
      console.error(`[abort] task failed: ${JSON.stringify(failedTask?.log ?? failedTask, null, 2)}`);
      process.exit(1);
    }

    if (derived === "completed") {
      const swapTask = tasks.find((t) => t.action_type === "swap" || t.type === "swap");
      const finalHash = swapTask
        ? taskHashes.get(String(swapTask.task_id ?? swapTask.id ?? "")) ??
          swapTask.tx_hash ??
          swapTask.evm_tx_hash
        : undefined;
      console.log(`\n[done] pipeline completed`);
      if (finalHash) {
        console.log(`  swap tx: ${finalHash}`);
        console.log(`  basescan: https://basescan.org/tx/${finalHash}`);
      }
      console.log(`  x402 receipts: ${receipts.length}`);
      return;
    }

    const pending = tasks.find((t) => {
      const key = String(t.task_id ?? t.id ?? "");
      return (
        t.status === "sign_pending" &&
        t.evm_tx_data?.to &&
        t.evm_tx_data?.data &&
        !signedTaskIds.has(key)
      );
    });

    if (pending?.evm_tx_data?.to && pending.evm_tx_data.data) {
      const key = String(pending.task_id ?? pending.id ?? "");
      const kind = pending.action_type ?? pending.type ?? "unknown";
      signedTaskIds.add(key);
      const value = pending.evm_tx_data.value ? BigInt(pending.evm_tx_data.value) : 0n;
      const gas = pending.evm_tx_data.gas ? BigInt(pending.evm_tx_data.gas) : undefined;
      console.log(`  signing ${kind} ${key.slice(0, 8)}...  gas=${gas?.toString() ?? "?"}`);
      const txHash = await signerClient.sendTransaction({
        to: pending.evm_tx_data.to,
        data: pending.evm_tx_data.data,
        value,
        gas,
      });
      console.log(`    broadcast: ${txHash}`);
      taskHashes.set(key, txHash);

      const submitRes = await elsa.post("/api/submit_transaction_hash", {
        task_id: pending.task_id ?? pending.id,
        tx_hash: txHash,
        status: "submitted",
      });
      const smr = extractReceipt(submitRes);
      if (receiptId(smr)) receipts.push(receiptId(smr)!);
    }

    await sleep(3000);
  }

  console.error(`[timeout] pipeline did not complete in 180s`);
  process.exit(1);
}

main().catch((err) => {
  console.error("\n[fatal]", err instanceof Error ? err.message : err);
  if (err?.response?.data) console.error(JSON.stringify(err.response.data, null, 2));
  process.exit(1);
});
