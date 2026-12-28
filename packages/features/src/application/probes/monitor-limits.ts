import { z } from "zod";
import { ProbeDestinationPolicy } from "../../adapters/probes/policy.js";

export interface CapacitySummary {
  count: number;
  active: number;
  units: number;
}
export const monitorLimitsSchema = z
  .strictObject({
    maxActive: z.number().int().min(1).max(1000),
    maxConfigured: z.number().int().min(1).max(10000),
    concurrency: z.number().int().min(1).max(32),
  })
  .refine((value) => value.maxConfigured >= value.maxActive);
export type MonitorLimits = z.infer<typeof monitorLimitsSchema>;
export const defaultMonitorLimits: Readonly<MonitorLimits> = Object.freeze({
  maxActive: 100,
  maxConfigured: 500,
  concurrency: 4,
});
export class MonitorCapacityError extends Error {
  constructor(
    readonly code: "configured_limit" | "active_limit" | "request_budget",
  ) {
    super(code);
  }
}
/** `requestUnits` is what the candidate costs against the request budget while it is enabled. */
export async function assertMonitorCapacity(
  store: {
    lockCapacity(): Promise<void>;
    capacitySummary(excludeId: string): Promise<CapacitySummary>;
  },
  candidate: { id: string; enabled: boolean },
  requestUnits: number,
  limits: MonitorLimits,
): Promise<void> {
  await store.lockCapacity();
  const existing = await store.capacitySummary(candidate.id);
  if (existing.count + 1 > limits.maxConfigured)
    throw new MonitorCapacityError("configured_limit");
  if (existing.active + (candidate.enabled ? 1 : 0) > limits.maxActive)
    throw new MonitorCapacityError("active_limit");
  if (
    existing.units + (candidate.enabled ? requestUnits : 0) >
    limits.concurrency * 800
  )
    throw new MonitorCapacityError("request_budget");
}
const monitorDeploymentSchema = z.strictObject({
  destinations: z.strictObject({
    hosts: z
      .array(
        z.strictObject({
          hostname: z.string().min(1).max(253),
          ports: z.array(z.number().int().min(1).max(65535)).min(1).max(100),
        }),
      )
      .max(1000),
    privateCidrs: z.array(z.string().min(1).max(64)).max(1000),
  }),
  limits: monitorLimitsSchema.default({ ...defaultMonitorLimits }),
});
export abstract class MonitorDeployment {
  readonly policy: ProbeDestinationPolicy;
  readonly limits: Readonly<MonitorLimits>;
  constructor(
    subject: "probe" | "metric",
    input: unknown = { destinations: { hosts: [], privateCidrs: [] } },
  ) {
    try {
      const value = monitorDeploymentSchema.parse(input);
      this.policy = new ProbeDestinationPolicy(value.destinations);
      this.limits = Object.freeze(value.limits);
    } catch {
      throw new Error(`Invalid ${subject} deployment configuration`);
    }
  }
}
export function parseMonitorDeploymentJson(
  subject: "probe" | "metric",
  value: string | undefined,
): unknown {
  if (value === undefined || value === "") return undefined;
  try {
    if (Buffer.byteLength(value) > 131072)
      throw new Error("configuration exceeds 128 KiB");
    return JSON.parse(value);
  } catch {
    throw new Error(`Invalid ${subject} deployment configuration`);
  }
}
