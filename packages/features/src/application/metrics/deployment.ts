import {
  MonitorDeployment,
  parseMonitorDeploymentJson,
} from "../probes/monitor-limits.js";

export class MetricDeployment extends MonitorDeployment {
  constructor(input?: unknown) {
    super("metric", input);
  }
  static fromJSON(value: string | undefined): MetricDeployment {
    return new MetricDeployment(parseMonitorDeploymentJson("metric", value));
  }
}
