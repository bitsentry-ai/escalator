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
export type CapacityLimitCode =
  | "configured_limit"
  | "active_limit"
  | "request_budget";
export function assertWithinMonitorLimits(
  summary: CapacitySummary,
  limits: MonitorLimits,
  onExceeded: (code: CapacityLimitCode) => never,
): void {
  if (summary.count > limits.maxConfigured) onExceeded("configured_limit");
  if (summary.active > limits.maxActive) onExceeded("active_limit");
  if (summary.units > limits.concurrency * 800) onExceeded("request_budget");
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
export function parseMonitorDeployment(
  subject: "probe" | "metric",
  input: unknown = { destinations: { hosts: [], privateCidrs: [] } },
): { policy: ProbeDestinationPolicy; limits: Readonly<MonitorLimits> } {
  try {
    const value = monitorDeploymentSchema.parse(input);
    return {
      policy: new ProbeDestinationPolicy(value.destinations),
      limits: Object.freeze(value.limits),
    };
  } catch {
    throw new Error(`Invalid ${subject} deployment configuration`);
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
