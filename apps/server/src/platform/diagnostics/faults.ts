import { resolve } from "node:path";
import {
  FaultBuffer,
  FaultRecorder,
  reportSharingState,
  type FaultSink,
} from "@bitsentry-escalator/features/application";
import { parseRelease } from "@bitsentry-escalator/features/contracts";
import { sharingDestination } from "./sharing-destination.js";

export const reportSharing = reportSharingState({
  token: sharingDestination.token,
  telemetry: process.env.ESCALATOR_TELEMETRY,
  doNotTrack: process.env.DO_NOT_TRACK,
});
export const sharedFaults =
  reportSharing === "on" ? new FaultBuffer() : undefined;

const sink: FaultSink = (level, line) => {
  const payload = JSON.stringify({
    level,
    pid: process.pid,
    timestamp: new Date().toISOString(),
    context: "EscalatorFault",
    message: line,
  });
  if (level === "warn") console.warn(payload);
  else console.error(payload);
  sharedFaults?.sink(level, line);
};
export const processFaults = new FaultRecorder({
  sink,
  release: parseRelease(process.env.ESCALATOR_RELEASE),
  now: Date.now,
  root: resolve(__dirname, "../../../../.."),
});
