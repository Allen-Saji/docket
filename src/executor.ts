import type { AxiosInstance } from "axios";
import type { DebateResult, ExecutionTrace, SwapQuote } from "./types.js";
import type { AgentConfig } from "./config.js";
import { extractReceipt } from "./x402/receipt.js";
import { getSignerClient } from "./wallet.js";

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

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function execute(
  debate: DebateResult,
  cfg: AgentConfig["executor"],
  tokenPair: AgentConfig["tokenPair"],
  elsa: AxiosInstance,
  walletAddress: `0x${string}`,
): Promise<Partial<ExecutionTrace>> {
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
    if (qr?.transactionHash) receipts.push(qr.transactionHash);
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
    if (er?.transactionHash) receipts.push(er.transactionHash);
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

    // 3. Poll, sign pending tasks, track swap tx hash
    const signerClient = getSignerClient();
    const deadline = Date.now() + cfg.swapPollTimeoutSeconds * 1000;
    const intervalMs = cfg.swapPollIntervalSeconds * 1000;
    let finalTxHash: string | undefined;
    const signedTaskIds = new Set<string>();

    while (Date.now() < deadline) {
      await sleep(intervalMs);
      const statusRes = await elsa.post("/api/get_transaction_status", {
        pipeline_id: pipelineId,
      });
      const sr = extractReceipt(statusRes);
      if (sr?.transactionHash) receipts.push(sr.transactionHash);
      totalCost += 0.001;

      const pipelineStatus =
        (statusRes.data.status as string | undefined) ??
        (statusRes.data.result?.status as string | undefined);
      const tasks =
        (statusRes.data.tasks as PipelineTask[] | undefined) ??
        (statusRes.data.result?.tasks as PipelineTask[] | undefined) ??
        [];

      if (pipelineStatus === "failed" || pipelineStatus === "error") {
        return {
          swapQuote,
          error: `pipeline ${pipelineStatus}`,
          x402Receipts: receipts,
          totalX402CostUsdc: totalCost,
        };
      }

      if (pipelineStatus === "completed" || pipelineStatus === "success") {
        const swapTx = tasks.find(
          (t) =>
            (t.action_type === "swap" || t.type === "swap") && t.tx_hash,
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
        const taskKey = String(pending.task_id ?? pending.id ?? "");
        signedTaskIds.add(taskKey);
        const txHash = await signerClient.sendTransaction({
          to: pending.tx_data.to,
          data: pending.tx_data.data,
          value: pending.tx_data.value
            ? BigInt(pending.tx_data.value.toString())
            : undefined,
          gas: pending.tx_data.gas
            ? BigInt(pending.tx_data.gas.toString())
            : undefined,
        });

        if (pending.action_type === "swap" || pending.type === "swap") {
          finalTxHash = txHash;
        }

        const submitRes = await elsa.post("/api/submit_transaction_hash", {
          task_id: pending.task_id ?? pending.id,
          tx_hash: txHash,
          status: "submitted",
        });
        const smr = extractReceipt(submitRes);
        if (smr?.transactionHash) receipts.push(smr.transactionHash);
        totalCost += 0.005;
      }
    }

    if (!finalTxHash) {
      return {
        swapQuote,
        error: `timeout after ${cfg.swapPollTimeoutSeconds}s waiting for pipeline`,
        x402Receipts: receipts,
        totalX402CostUsdc: totalCost,
      };
    }

    return {
      swapQuote,
      txHash: finalTxHash,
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
