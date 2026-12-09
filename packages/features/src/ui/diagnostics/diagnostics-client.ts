import type { DiagnosticsReport } from "../../contracts/index.js";
export interface DiagnosticsClient {
  report(): Promise<DiagnosticsReport>;
}
