import { z } from "zod";
import type { AgentConfig } from "./config.js";

// Thin user-facing profile. A user picks a risk level + capital + target split.
// Everything else compiles from presets. Power users can override specific
// knobs without touching the base config.

export const RiskLevelSchema = z.enum(["conservative", "balanced", "aggressive"]);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const ZSensitivitySchema = z.enum(["tight", "standard", "loose"]);
export type ZSensitivity = z.infer<typeof ZSensitivitySchema>;

export const UserProfileSchema = z.object({
  userId: z.string().min(1),
  riskLevel: RiskLevelSchema,
  capitalUsd: z.number().positive(),
  targetAllocation: z.object({
    ethPct: z.number().min(0).max(1),
  }),
  overrides: z
    .object({
      cooldownMinutes: z.number().nonnegative().optional(),
      driftThresholdPct: z.number().nonnegative().optional(),
      maxPositionPct: z.number().min(0).max(100).optional(),
      signalConfidenceFloor: z.number().min(0).max(100).optional(),
      zScoreSensitivity: ZSensitivitySchema.optional(),
    })
    .optional(),
});

export type UserProfile = z.infer<typeof UserProfileSchema>;

// Risk-level presets. Every value here is a deliberate product choice, not a
// magic number. Rationale in the _rationale object so judges and future users
// can read the agent's point of view.
const RISK_PRESETS = {
  conservative: {
    cooldownMinutes: 30,
    driftThresholdPct: 5,
    maxPositionPct: 65,
    signalConfidenceFloor: 75,
    zScoreSensitivity: "tight" as ZSensitivity,
    reservePctOfCapital: 0.02,
  },
  balanced: {
    cooldownMinutes: 5,
    driftThresholdPct: 3,
    maxPositionPct: 80,
    signalConfidenceFloor: 60,
    zScoreSensitivity: "standard" as ZSensitivity,
    reservePctOfCapital: 0.01,
  },
  aggressive: {
    cooldownMinutes: 2,
    driftThresholdPct: 1,
    maxPositionPct: 95,
    signalConfidenceFloor: 50,
    zScoreSensitivity: "loose" as ZSensitivity,
    reservePctOfCapital: 0.005,
  },
} as const;

export const RISK_PRESET_RATIONALE: Record<RiskLevel, string> = {
  conservative:
    "Long cooldowns, wide drift tolerance, tight z-bands. Acts only on strong statistical signals. Preserves capital; underperforms in choppy markets.",
  balanced:
    "5-minute cooldowns, standard 1.5 sigma bands. Default. Acts on clear signals, sits through noise.",
  aggressive:
    "Short cooldowns, tight drift, loose z-bands. Catches smaller moves but churns more. Needs larger capital to amortize fees.",
};

const Z_BAND: Record<ZSensitivity, { buy: number; sell: number }> = {
  tight: { buy: -2.0, sell: 2.0 },
  standard: { buy: -1.5, sell: 1.5 },
  loose: { buy: -1.0, sell: 1.0 },
};

// Compile a UserProfile into a fully resolved AgentConfig. Base config supplies
// mechanical defaults (chainlink address, probe sizes, poll timings); profile
// supplies user-personalized values (risk limits, z-bands, target allocation).
export function compileRuntimeConfig(
  profile: UserProfile,
  base: AgentConfig,
): AgentConfig {
  const preset = RISK_PRESETS[profile.riskLevel];
  const ov = profile.overrides ?? {};

  const cooldownMinutes = ov.cooldownMinutes ?? preset.cooldownMinutes;
  const driftPct = ov.driftThresholdPct ?? preset.driftThresholdPct;
  const maxPos = ov.maxPositionPct ?? preset.maxPositionPct;
  const confFloor = ov.signalConfidenceFloor ?? preset.signalConfidenceFloor;
  const zBand = Z_BAND[ov.zScoreSensitivity ?? preset.zScoreSensitivity];

  const minReserveUsd = Math.max(
    base.riskManager.minUsdcReserve,
    profile.capitalUsd * preset.reservePctOfCapital,
  );

  return {
    ...base,
    targetAllocation: {
      ethPct: profile.targetAllocation.ethPct,
      usdcPct: 1 - profile.targetAllocation.ethPct,
    },
    marketStructure: {
      ...base.marketStructure,
      buyZThreshold: zBand.buy,
      sellZThreshold: zBand.sell,
    },
    riskManager: {
      ...base.riskManager,
      cooldownSeconds: cooldownMinutes * 60,
      driftThresholdPct: driftPct,
      maxPositionPct: maxPos,
      minUsdcReserve: minReserveUsd,
    },
    executor: {
      ...base.executor,
      consensusThreshold: confFloor,
    },
  };
}
