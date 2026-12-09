import { resolve } from "node:path";
import { ConsoleLogger, Module } from "@nestjs/common";
import {
  FaultRecorder,
  type FaultSink,
} from "@bitsentry-escalator/features/application";
import { parseRelease } from "@bitsentry-escalator/features/contracts";

const logger = new ConsoleLogger("EscalatorFault", { json: true });
const sink: FaultSink = (level, line) => {
  if (level === "warn") logger.warn(line);
  else logger.error(line);
};
/** The process's only recorder: Nest providers and the crash monitor share its counts. */
export const processFaults = new FaultRecorder({
  sink,
  release: parseRelease(process.env.ESCALATOR_RELEASE),
  now: Date.now,
  root: resolve(__dirname, "../../../../.."),
});
@Module({
  providers: [{ provide: FaultRecorder, useValue: processFaults }],
  exports: [FaultRecorder],
})
export class DiagnosticsModule {}
