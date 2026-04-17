import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import {
  UserProfileSchema,
  type UserProfile,
  compileRuntimeConfig,
} from "./profile.js";

const here = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(here, "..", "config.json");
const profilePath = resolve(here, "..", "profile.json");

const AgentConfigSchema = z.object({
  trigger: z.object({
    mode: z.enum(["interval", "manual"]),
    intervalSeconds: z.number().positive(),
  }),
  tokenPair: z.object({
    from: z.string(),
    to: z.string(),
  }),
  targetAllocation: z.object({
    ethPct: z.number().min(0).max(1),
    usdcPct: z.number().min(0).max(1),
  }),
  marketStructure: z.object({
    chainlinkFeedAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    windowRounds: z.number().int().positive(),
    buyZThreshold: z.number().negative(),
    sellZThreshold: z.number().positive(),
    momentumRounds: z.number().int().positive(),
    weight: z.number().min(0).max(1),
  }),
  liquidity: z.object({
    probeSizesUsdc: z.array(z.number().positive()).min(2),
    elasticityThreshold: z.number().positive(),
    weight: z.number().min(0).max(1),
  }),
  riskManager: z.object({
    cooldownSeconds: z.number().nonnegative(),
    cooldownOverrideConfidence: z.number().min(0).max(100),
    driftThresholdPct: z.number().nonnegative(),
    minUsdcReserve: z.number().nonnegative(),
    maxPositionPct: z.number().min(0).max(100),
    weight: z.number().min(0).max(1),
  }),
  executor: z.object({
    consensusThreshold: z.number().min(0).max(100),
    maxSlippagePct: z.number().positive(),
    swapPollTimeoutSeconds: z.number().positive(),
    swapPollIntervalSeconds: z.number().positive(),
  }),
  _rationales: z.record(z.string()).optional(),
});

export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export function loadBaseConfig(): AgentConfig {
  const raw = JSON.parse(readFileSync(configPath, "utf-8"));
  return AgentConfigSchema.parse(raw);
}

export function loadProfile(): UserProfile {
  const raw = JSON.parse(readFileSync(profilePath, "utf-8"));
  return UserProfileSchema.parse(raw);
}

// Loads base + profile and returns the runtime config the pipeline actually
// uses. Pipeline code never reads config.json directly; this is the entry
// point so profile overrides always apply.
export function loadRuntimeConfig(): {
  base: AgentConfig;
  profile: UserProfile;
  runtime: AgentConfig;
} {
  const base = loadBaseConfig();
  const profile = loadProfile();
  const runtime = compileRuntimeConfig(profile, base);
  return { base, profile, runtime };
}

// Backwards-compat alias; existing callers of loadConfig() get the runtime
// config so profile is honored everywhere by default.
export function loadConfig(): AgentConfig {
  return loadRuntimeConfig().runtime;
}
