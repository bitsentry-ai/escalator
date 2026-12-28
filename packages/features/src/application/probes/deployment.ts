import {
  MonitorDeployment,
  parseMonitorDeploymentJson,
} from "./monitor-limits.js";

export class ProbeDeployment extends MonitorDeployment {
  constructor(input?: unknown) {
    super("probe", input);
  }
  static fromJSON(value: string | undefined): ProbeDeployment {
    return new ProbeDeployment(parseMonitorDeploymentJson("probe", value));
  }
}
