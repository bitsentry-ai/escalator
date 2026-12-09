import type { TRPCError } from "@trpc/server";
import type { FaultRecorder } from "@bitsentry-escalator/features/application";
import { appRouter } from "./router.js";

const procedures: ReadonlySet<string> = new Set(
  Object.keys(appRouter._def.procedures),
);
/** Only unexpected failures are faults. A procedure name is kept only if the
 * router owns it. */
export function requestFaultReporter(faults: Pick<FaultRecorder, "record">) {
  return ({ error, path }: { error: TRPCError; path: string | undefined }) => {
    if (error.code !== "INTERNAL_SERVER_ERROR") return;
    faults.record(
      "request.failed",
      { procedure: path && procedures.has(path) ? path : "unknown" },
      error.cause ?? error,
    );
  };
}
