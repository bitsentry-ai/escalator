import type { ProbeDestinationPolicy } from "../../adapters/probes/policy.js";
import type { ProbeLimits } from "./capacity.js";
import {
  parseMonitorDeployment,
  parseMonitorDeploymentJson,
} from "./monitor-limits.js";

export class ProbeDeployment {
  readonly policy: ProbeDestinationPolicy;
  readonly limits: Readonly<ProbeLimits>;
  constructor(input?: unknown) {
    const parsed = parseMonitorDeployment("probe", input);
    this.policy = parsed.policy;
    this.limits = parsed.limits;
  }
  static fromJSON(value: string | undefined): ProbeDeployment {
    return new ProbeDeployment(parseMonitorDeploymentJson("probe", value));
  }
}
