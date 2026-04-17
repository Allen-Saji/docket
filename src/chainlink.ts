import { getPublicClient } from "./wallet.js";

const AGGREGATOR_V3_ABI = [
  {
    inputs: [],
    name: "latestRoundData",
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "_roundId", type: "uint80" }],
    name: "getRoundData",
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "decimals",
    outputs: [{ name: "", type: "uint8" }],
    stateMutability: "view",
    type: "function",
  },
] as const;

export type ChainlinkRound = {
  roundId: bigint;
  price: number;
  updatedAt: number;
};

export async function fetchFeedDecimals(
  feedAddress: `0x${string}`,
): Promise<number> {
  const client = getPublicClient();
  const d = await client.readContract({
    address: feedAddress,
    abi: AGGREGATOR_V3_ABI,
    functionName: "decimals",
  });
  return Number(d);
}

export async function fetchLatestRound(
  feedAddress: `0x${string}`,
  decimals: number,
): Promise<ChainlinkRound> {
  const client = getPublicClient();
  const [roundId, answer, , updatedAt] = await client.readContract({
    address: feedAddress,
    abi: AGGREGATOR_V3_ABI,
    functionName: "latestRoundData",
  });
  return {
    roundId,
    price: Number(answer) / 10 ** decimals,
    updatedAt: Number(updatedAt),
  };
}

// Walks backwards from `latestRoundId` collecting valid rounds.
//
// Chainlink on Base is deviation-triggered (~0.5%) with long heartbeats, so
// many roundIds within a phase don't have data — they return zeroed structs.
// We scan `maxScan` IDs back in parallel batches and early-return once we
// have `targetCount` valid rounds. A valid round has a non-zero answer AND
// a non-zero startedAt (zeroed structs have startedAt=0).
export async function fetchHistoricalRounds(
  feedAddress: `0x${string}`,
  latestRoundId: bigint,
  decimals: number,
  opts: { targetCount: number; maxScan?: number } = { targetCount: 20 },
): Promise<ChainlinkRound[]> {
  const client = getPublicClient();
  const divisor = 10 ** decimals;
  const targetCount = opts.targetCount;
  const maxScan = opts.maxScan ?? Math.max(200, targetCount * 10);
  const BATCH = 25;

  const results: ChainlinkRound[] = [];

  for (let offset = 0; offset < maxScan; offset += BATCH) {
    const batchIds = Array.from({ length: Math.min(BATCH, maxScan - offset) }, (_, i) =>
      latestRoundId - BigInt(offset + i),
    );
    const batch = await Promise.all(
      batchIds.map(async (roundId) => {
        try {
          const [id, answer, startedAt, updatedAt] = await client.readContract({
            address: feedAddress,
            abi: AGGREGATOR_V3_ABI,
            functionName: "getRoundData",
            args: [roundId],
          });
          const ans = Number(answer);
          if (!Number.isFinite(ans) || ans <= 0) return null;
          if (Number(startedAt) === 0) return null;
          return {
            roundId: id,
            price: ans / divisor,
            updatedAt: Number(updatedAt),
          };
        } catch {
          return null;
        }
      }),
    );
    for (const r of batch) if (r) results.push(r);
    if (results.length >= targetCount) break;
  }

  return results.slice(0, targetCount);
}
