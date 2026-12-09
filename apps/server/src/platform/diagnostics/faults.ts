import { resolve } from "node:path";
import { ConsoleLogger, Module } from "@nestjs/common";
import {
  FaultBuffer,
  FaultRecorder,
  reportSharingState,
  type FaultSink,
} from "@bitsentry-escalator/features/application";
import { parseRelease } from "@bitsentry-escalator/features/contracts";
import { sharingDestination } from "./sharing-destination.js";

/** Read once at startup from the process environment. */
export const reportSharing = reportSharingState({
  token: sharingDestination.token,
  telemetry: process.env.ESCALATOR_TELEMETRY,
  doNotTrack: process.env.DO_NOT_TRACK,
});
/** Faults kept for the next daily report; absent when sharing is off. */
export const sharedFaults =
  reportSharing === "on" ? new FaultBuffer() : undefined;

const logger = new ConsoleLogger("EscalatorFault", { json: true });
const sink: FaultSink = (level, line) => {
  if (level === "warn") logger.warn(line);
  else logger.error(line);
  sharedFaults?.sink(level, line);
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
