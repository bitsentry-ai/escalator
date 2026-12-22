import type { ProbeDestinationPolicy } from "../../adapters/probes/policy.js";
import type { MetricLimits } from "./capacity.js";
import {
  parseMonitorDeployment,
  parseMonitorDeploymentJson,
} from "../probes/monitor-limits.js";

export class MetricDeployment {
  readonly policy: ProbeDestinationPolicy;
  readonly limits: Readonly<MetricLimits>;
  constructor(input?: unknown) {
    const parsed = parseMonitorDeployment("metric", input);
    this.policy = parsed.policy;
    this.limits = parsed.limits;
  }
  static fromJSON(value: string | undefined): MetricDeployment {
    return new MetricDeployment(parseMonitorDeploymentJson("metric", value));
  }
}
