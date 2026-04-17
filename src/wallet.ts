import { createWalletClient, createPublicClient, http, publicActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";

export function getAccount() {
  const pk = process.env.PRIVATE_KEY;
  if (!pk) throw new Error("PRIVATE_KEY not set");
  return privateKeyToAccount(pk as `0x${string}`);
}

// Combined wallet + public client. x402-axios expects a signer with both
// wallet and public actions available on the same object.
export function getSignerClient() {
  const rpcUrl = process.env.RPC_URL ?? "https://mainnet.base.org";
  return createWalletClient({
    account: getAccount(),
    chain: base,
    transport: http(rpcUrl),
  }).extend(publicActions);
}

export function getPublicClient() {
  const rpcUrl = process.env.RPC_URL ?? "https://mainnet.base.org";
  return createPublicClient({
    chain: base,
    transport: http(rpcUrl),
  });
}
