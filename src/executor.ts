import type { AxiosInstance } from "axios";
import type { DebateResult, ExecutionTrace, SwapQuote } from "./types.js";
import type { AgentConfig } from "./config.js";
import { extractReceipt, receiptId } from "./x402/receipt.js";
import { getSignerClient } from "./wallet.js";

type PipelineTask = {
  task_id?: string;
  id?: string;
  action_type?: string;
  type?: string;
  status?: string;
  short_description?: string;
  task_description?: string;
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
};

export type ExecutorEvent =
  | { kind: "quote_requested"; amountUsd: string }
  | {
      kind: "quote_received";
      priceImpactPct: number;
      amountOut: string;
      receiptId: string | null;
    }
  | { kind: "swap_submitted"; pipelineId: string; receiptId: string | null }
  | {
      kind: "status_polled";
      tasks: Array<{ type: string; status: string }>;
      receiptId: string | null;
    }
  | {
      kind: "task_signing";
      taskType: string;
      taskId: string;
      gas: bigint;
      to: string;
    }
  | { kind: "task_broadcast"; taskType: string; taskId: string; txHash: string }
  | {
      kind: "task_submitted";
      taskType: string;
      taskId: string;
      receiptId: string | null;
    }
  | { kind: "pipeline_completed"; elapsedMs: number; finalTxHash?: string }
  | { kind: "pipeline_failed"; reason: string };

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function deriveStatus(
  tasks: PipelineTask[],
): "pending" | "completed" | "failed" {
  if (tasks.length === 0) return "pending";
  if (tasks.some((t) => t.status === "failed" || t.status === "error"))
    return "failed";
  if (tasks.every((t) => t.status === "success" || t.status === "completed"))
    return "completed";
  return "pending";
}

function taskKind(t: PipelineTask): string {
  return t.action_type ?? t.type ?? "unknown";
}

export type ExecuteOptions = {
  onEvent?: (event: ExecutorEvent) => void;
};

export async function execute(
  debate: DebateResult,
  cfg: AgentConfig["executor"],
  tokenPair: AgentConfig["tokenPair"],
  elsa: AxiosInstance,
  walletAddress: `0x${string}`,
  opts: ExecuteOptions = {},
): Promise<Partial<ExecutionTrace>> {
  const emit = opts.onEvent ?? (() => {});
  const startedAt = Date.now();

  if (debate.vetoed) {
    return { error: `vetoed: ${debate.vetoReason ?? "unspecified"}` };
  }
  if (debate.consensus === "HOLD") {
    return { error: "no action: consensus HOLD" };
  }
  if (debate.consensusConfidence < cfg.consensusThreshold) {
    return {
      error: `confidence ${Math.round(debate.consensusConfidence)} below threshold ${cfg.consensusThreshold}`,
    };
  }
  if (debate.proposedTradeUsd <= 0) {
    return { error: "no action: proposed size is zero" };
  }

  const usdc =
    process.env.USDC_ADDRESS ?? "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const weth =
    process.env.WETH_ADDRESS ?? "0x4200000000000000000000000000000000000006";

  const buyDirection = debate.consensus === "BUY";
  const fromToken = buyDirection ? usdc : weth;
  const toToken = buyDirection ? weth : usdc;
  const fromAmount = debate.proposedTradeUsd.toFixed(6);

  const receipts: string[] = [];
  let totalCost = 0;

  try {
    // 1. Final quote at RM-chosen size
    emit({ kind: "quote_requested", amountUsd: fromAmount });
    const quoteRes = await elsa.post("/api/get_swap_quote", {
      from_chain: "base",
      from_token: fromToken,
      from_amount: fromAmount,
      to_chain: "base",
      to_token: toToken,
      wallet_address: walletAddress,
      slippage: cfg.maxSlippagePct,
    });
    const qr = extractReceipt(quoteRes);
    if (receiptId(qr)) receipts.push(receiptId(qr)!);
    totalCost += 0.01;

    const quoteTasks =
      (quoteRes.data.quote as Array<Record<string, unknown>> | undefined) ?? [];
    const swapTask = quoteTasks.find((q) => q.action_type === "swap") as
      | { estimate?: Record<string, unknown> }
      | undefined;
    const est = swapTask?.estimate;
    if (!est) {
      return {
        error: "quote response missing swap estimate",
        x402Receipts: receipts,
        totalX402CostUsdc: totalCost,
      };
    }
    const priceImpact = Number(est.price_impact ?? 0);
    emit({
      kind: "quote_received",
      priceImpactPct: priceImpact,
      amountOut: String(est.to_amount ?? ""),
      receiptId: receiptId(qr),
    });

    if (priceImpact > cfg.maxSlippagePct) {
      return {
        error: `price impact ${priceImpact}% exceeds max slippage ${cfg.maxSlippagePct}%`,
        x402Receipts: receipts,
        totalX402CostUsdc: totalCost,
      };
    }

    const swapQuote: SwapQuote = {
      fromToken,
      toToken,
      amountIn: String(est.from_amount ?? fromAmount),
      expectedAmountOut: String(est.to_amount ?? ""),
      priceImpactPct: priceImpact,
      route: [tokenPair.from, tokenPair.to],
    };

    // 2. Execute swap
    const execRes = await elsa.post("/api/execute_swap", {
      from_chain: "base",
      from_token: fromToken,
      from_amount: fromAmount,
      to_chain: "base",
      to_token: toToken,
      wallet_address: walletAddress,
      slippage: cfg.maxSlippagePct,
      dry_run: false,
    });
    const er = extractReceipt(execRes);
    if (receiptId(er)) receipts.push(receiptId(er)!);
    totalCost += 0.02;

    const pipelineId =
      (execRes.data.pipeline_id as string | undefined) ??
      (execRes.data.result?.pipeline_id as string | undefined);
    if (!pipelineId) {
      return {
        swapQuote,
        error: "execute_swap returned no pipeline_id",
        x402Receipts: receipts,
        totalX402CostUsdc: totalCost,
      };
    }

    emit({
      kind: "swap_submitted",
      pipelineId,
      receiptId: receiptId(er),
    });

    // 3. Poll, sign pending tasks, track swap tx hash.
    const signerClient = getSignerClient();
    const deadline = Date.now() + cfg.swapPollTimeoutSeconds * 1000;
    const intervalMs = cfg.swapPollIntervalSeconds * 1000;
    const signedTaskIds = new Set<string>();
    const taskHashes = new Map<string, string>();

    while (Date.now() < deadline) {
      await sleep(intervalMs);

      const statusRes = await elsa.post("/api/get_transaction_status", {
        pipeline_id: pipelineId,
      });
      const sr = extractReceipt(statusRes);
      if (receiptId(sr)) receipts.push(receiptId(sr)!);
      totalCost += 0.001;

      const tasks: PipelineTask[] =
        (statusRes.data.status as PipelineTask[] | undefined) ?? [];

      emit({
        kind: "status_polled",
        tasks: tasks.map((t) => ({
          type: taskKind(t),
          status: t.status ?? "unknown",
        })),
        receiptId: receiptId(sr),
      });

      const derived = deriveStatus(tasks);

      if (derived === "failed") {
        const failed = tasks.find(
          (t) => t.status === "failed" || t.status === "error",
        );
        const reason = failed
          ? `task ${taskKind(failed)} ${failed.status}`
          : "pipeline failed";
        emit({ kind: "pipeline_failed", reason });
        return {
          swapQuote,
          error: reason,
          x402Receipts: receipts,
          totalX402CostUsdc: totalCost,
        };
      }

      if (derived === "completed") {
        const swapTx = tasks.find(
          (t) => taskKind(t) === "swap",
        );
        const key = String(swapTx?.task_id ?? swapTx?.id ?? "");
        const finalHash =
          taskHashes.get(key) ?? swapTx?.tx_hash ?? swapTx?.evm_tx_hash;
        emit({
          kind: "pipeline_completed",
          elapsedMs: Date.now() - startedAt,
          finalTxHash: finalHash,
        });
        return {
          swapQuote,
          txHash: finalHash,
          x402Receipts: receipts,
          totalX402CostUsdc: totalCost,
        };
      }

      const pending = tasks.find((t) => {
        const k = String(t.task_id ?? t.id ?? "");
        return (
          t.status === "sign_pending" &&
          t.evm_tx_data?.to &&
          t.evm_tx_data?.data &&
          !signedTaskIds.has(k)
        );
      });
      if (pending?.evm_tx_data?.to && pending.evm_tx_data.data) {
        const key = String(pending.task_id ?? pending.id ?? "");
        const kind = taskKind(pending);
        signedTaskIds.add(key);
        const gas = pending.evm_tx_data.gas
          ? BigInt(pending.evm_tx_data.gas)
          : 0n;
        const value = pending.evm_tx_data.value
          ? BigInt(pending.evm_tx_data.value)
          : 0n;

        emit({
          kind: "task_signing",
          taskType: kind,
          taskId: key,
          gas,
          to: pending.evm_tx_data.to,
        });

        const txHash = await signerClient.sendTransaction({
          to: pending.evm_tx_data.to,
          data: pending.evm_tx_data.data,
          value,
          gas: gas > 0n ? gas : undefined,
        });

        emit({ kind: "task_broadcast", taskType: kind, taskId: key, txHash });
        taskHashes.set(key, txHash);

        const submitRes = await elsa.post("/api/submit_transaction_hash", {
          task_id: pending.task_id ?? pending.id,
          tx_hash: txHash,
          status: "submitted",
        });
        const smr = extractReceipt(submitRes);
        if (receiptId(smr)) receipts.push(receiptId(smr)!);
        totalCost += 0.005;

        emit({
          kind: "task_submitted",
          taskType: kind,
          taskId: key,
          receiptId: receiptId(smr),
        });
      }
    }

    emit({
      kind: "pipeline_failed",
      reason: `timeout after ${cfg.swapPollTimeoutSeconds}s`,
    });
    return {
      swapQuote,
      error: `timeout after ${cfg.swapPollTimeoutSeconds}s waiting for pipeline`,
      x402Receipts: receipts,
      totalX402CostUsdc: totalCost,
    };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : String(err),
      x402Receipts: receipts,
      totalX402CostUsdc: totalCost,
    };
  }
}
