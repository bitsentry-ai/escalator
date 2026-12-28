import type {
  WatchEvidenceWindow,
  WorkspaceId,
} from "../../src/contracts/index.js";
export const at = (seconds: number) =>
  new Date(
    Date.parse("2026-10-04T00:00:00.000Z") + seconds * 1000,
  ).toISOString();
/** Complete, healthy evidence with one sample per minute from one configuration. */
export const watchWindow =
  (workspaceId: WorkspaceId, streamId: string) =>
  (
    kind: "probe" | "metric",
    from: number,
    to: number,
    visible: number,
  ): WatchEvidenceWindow => {
    return {
      workspaceId,
      streamId,
      startAt: at(from),
      endAt: at(to),
      visibleAt: at(visible),
      complete: true,
      configurationCompatible: true,
      segments: [
        {
          version: 1,
          startAt: at(from),
          endAt: at(to),
          recordedAt: at(-1000),
          enabled: true,
          anchorAt: at(0),
          stepSeconds: 60,
        },
      ],
      samples: Array.from({ length: (to - from) / 60 }, (_, index) => {
        const point = from + index * 60;
        return {
          id: `sample-${point}`,
          version: 1,
          slotAt: at(point),
          observedAt: at(point + 1),
          receivedAt: at(point + 2),
          usable: true,
          reading:
            kind === "probe"
              ? { kind: "probe" as const, state: "healthy" as const }
              : {
                  kind: "metric" as const,
                  quality: "complete" as const,
                  requests: 100,
                  errors: 0,
                },
        };
      }),
    };
  };
