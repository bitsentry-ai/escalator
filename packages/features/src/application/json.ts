import { createHash } from "node:crypto";
export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
export function isJsonContentType(value: string | undefined): boolean {
  return /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?\s*$/i.test(
    value ?? "",
  );
}
