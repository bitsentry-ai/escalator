import { useCallback } from "react";
import {
  investigationSourceOptionsInputSchema,
  type DetectionRule,
  type IncidentPageInput,
} from "../../contracts/index.js";
import type { RulesProps } from "./types.js";
/** Pages of the sources a rule of this kind can read; none until the kind is known. */
export function useSourceOptions(
  client: RulesProps["client"],
  scope: RulesProps["scope"],
  kind: DetectionRule["selector"]["kind"] | undefined,
) {
  return useCallback(
    async (page: IncidentPageInput) => {
      if (!kind) return { items: [], next: null };
      const result = await client.sources(
        investigationSourceOptionsInputSchema.parse({
          ...scope,
          ...page,
          kind: kind === "signal" ? "alert" : kind,
        }),
      );
      return {
        items: result.items.map((row) => ({
          id: row.sourceId,
          name: row.name,
          enabled: row.enabled,
        })),
        next: result.next,
      };
    },
    [client, scope.serviceId, scope.environmentId, kind],
  );
}
