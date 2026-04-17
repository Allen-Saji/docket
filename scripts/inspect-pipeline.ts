import "dotenv/config";
import { createElsaClient } from "../src/x402/client.js";

async function main() {
  const pipelineId = process.argv[2];
  if (!pipelineId) {
    console.error("usage: pnpm tsx scripts/inspect-pipeline.ts <pipeline_id>");
    process.exit(1);
  }
  const elsa = createElsaClient();
  const res = await elsa.post("/api/get_transaction_status", {
    pipeline_id: pipelineId,
  });
  console.log(JSON.stringify(res.data, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
