import type {
  DiagnosticsReport,
  DiagnosticsSharing,
} from "../../contracts/index.js";
export interface DiagnosticsClient {
  report(): Promise<DiagnosticsReport>;
  sharing(): Promise<DiagnosticsSharing>;
}
