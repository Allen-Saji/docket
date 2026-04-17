import "dotenv/config";
import { createElsaClient } from "../src/x402/client.js";
import { getAccount } from "../src/wallet.js";

async function main() {
  const elsa = createElsaClient();
  const account = getAccount();
  console.log(`Wallet: ${account.address}`);
  const res = await elsa.post("/api/get_balances", {
    wallet_address: account.address,
  });
  console.log("STATUS:", res.status);
  console.log("BODY:");
  console.log(JSON.stringify(res.data, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
