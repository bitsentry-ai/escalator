import { z } from "zod";
import {
  diagnosticsReportSchema,
  faultPropertiesSchemas,
  type FaultKind,
  type Release,
} from "./diagnostics.js";

export const reportSharingStateSchema = z.enum(["on", "off"]);
export type ReportSharingState = z.infer<typeof reportSharingStateSchema>;
/** What the Diagnostics screen shows about sharing. The install ID is never part of the report. */
export const diagnosticsSharingSchema = z.strictObject({
  sharing: reportSharingStateSchema,
  installId: z.uuid().nullable(),
});
export type DiagnosticsSharing = z.infer<typeof diagnosticsSharingSchema>;

const plainRelease = /^(?:[0-9a-f]{7,40}|\d{1,9}\.\d{1,9}\.\d{1,9})$/;
export const sharedReleaseSchema = z.union([
  z.literal("unknown"),
  z.literal("custom"),
  z.string().regex(plainRelease),
]);
export type SharedRelease = z.infer<typeof sharedReleaseSchema>;
/** A commit hash or a plain `x.y.z` is shared as is; any other release becomes `custom`. */
export function sharedRelease(release: Release): SharedRelease {
  if (release === "unknown") return "unknown";
  return plainRelease.test(release) ? release : "custom";
}

function flatShape(
  schema: z.core.$ZodType,
  prefix: string,
): [string, z.core.$ZodType][] {
  const inner = schema instanceof z.ZodNullable ? schema.unwrap() : schema;
  if (inner instanceof z.ZodObject)
    return Object.entries(inner.shape).flatMap(([key, value]) =>
      flatShape(value, prefix ? `${prefix}_${key}` : key),
    );
  if (inner instanceof z.ZodRecord && inner.keyType instanceof z.ZodEnum)
    return inner.keyType.options.flatMap((key) =>
      flatShape(inner.valueType, `${prefix}_${String(key)}`),
    );
  return [[prefix, inner]];
}
const commonProperties = {
  product: z.literal("escalator"),
  format: diagnosticsReportSchema.shape.format,
  release: sharedReleaseSchema,
  $process_person_profile: z.literal(false),
  $geoip_disable: z.literal(true),
};
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const reportLeaves = flatShape(diagnosticsReportSchema, "").filter(
  ([key]) => !(key in commonProperties),
);
/** Flat report keys, derived from the report schema. A null section sends none of its keys. */
export const sharedReportKeys = reportLeaves.map(([key]) => key);
const reportPropertiesSchema = z.strictObject({
  ...Object.fromEntries(
    reportLeaves.map(([key, value]) => [key, z.optional(value)]),
  ),
  ...commonProperties,
  faults_dropped: count,
});
const errorName = z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,63}$/);
/** `path:line:column`, then the function name when V8 knows it. */
const errorFrame = z
  .string()
  .max(300)
  .regex(
    /^(?:node:[a-z_/]{1,80}|(?:apps|packages|node_modules)\/[A-Za-z0-9_./@-]+):\d{1,7}:\d{1,7}(?: (?:async )?[A-Za-z_$][A-Za-z0-9_$.<>]{0,80})?$/,
  )
  .refine((frame) => !frame.includes(".."));
export const maxSharedFrames = 4;
const faultEventProperties = {
  ...commonProperties,
  count: count.min(1),
  error_name: errorName.optional(),
  error_code: z
    .string()
    .regex(/^[A-Za-z0-9_]{1,32}$/)
    .optional(),
  error_causes: z.array(errorName).max(6),
  error_frames: z.array(errorFrame).max(maxSharedFrames),
};
const faultEvent = <K extends FaultKind>(kind: K) =>
  faultPropertiesSchemas[kind].extend({
    fault: z.literal(kind),
    ...faultEventProperties,
  });
const faultPropertiesSchema = z.discriminatedUnion("fault", [
  faultEvent("job.attempt_failed"),
  faultEvent("job.failed"),
  faultEvent("loop.failed"),
  faultEvent("request.failed"),
  faultEvent("process.crashed"),
]);
/** Every event the sender may share, with the only properties it may carry. */
export const sharingEventSchemas = {
  escalator_report: reportPropertiesSchema,
  escalator_fault: faultPropertiesSchema,
} as const;
export type SharingEventName = keyof typeof sharingEventSchemas;
