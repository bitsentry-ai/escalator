export interface ScrubbedFrame {
  function?: string;
  file: string;
  line: number;
  column: number;
}
export interface ScrubbedCause {
  name: string;
  code?: string;
}
/** Names, codes and code locations only: never a message, payload, URL, host or id. */
export interface ScrubbedError extends ScrubbedCause {
  causes?: ScrubbedCause[];
  frames?: ScrubbedFrame[];
}
const namePattern = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const codePattern = /^[A-Za-z0-9_]{1,32}$/;
const functionPattern = /^(?:async )?[A-Za-z_$][A-Za-z0-9_$.<>]{0,80}$/;
const pathPattern = /^[A-Za-z0-9_./@-]+$/;
const builtinPattern = /^node:[a-z_/]{1,80}$/;
const packagePattern =
  /^node_modules\/(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_./@-]+$/;
const maxFrames = 8;
const maxCauseDepth = 3;
const maxAggregate = 3;

function read(value: unknown, key: string): unknown {
  try {
    if ((typeof value !== "object" && typeof value !== "function") || !value)
      return undefined;
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
}
function isError(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}
function isAggregate(value: unknown): boolean {
  try {
    return value instanceof AggregateError;
  } catch {
    return false;
  }
}
function identify(value: unknown): ScrubbedCause {
  if (!isError(value)) return { name: "NonError" };
  const name = read(value, "name");
  const code = read(value, "code");
  return {
    name: typeof name === "string" && namePattern.test(name) ? name : "Error",
    ...(typeof code === "string" && codePattern.test(code) ? { code } : {}),
  };
}
function causesOf(value: unknown): ScrubbedCause[] {
  const causes: ScrubbedCause[] = [];
  let current = value;
  for (let depth = 0; depth < maxCauseDepth; depth++) {
    current = read(current, "cause");
    if (current === undefined) break;
    causes.push(identify(current));
  }
  const errors = isAggregate(value) ? read(value, "errors") : undefined;
  for (let index = 0; index < maxAggregate; index++) {
    if (!Array.isArray(errors) || index >= errors.length) break;
    causes.push(identify(read(errors, String(index))));
  }
  return causes;
}
/** V8 writes `${name}: ${message}`, or only the name when the message is empty. */
function framesText(value: unknown): string | undefined {
  const stack = read(value, "stack");
  const name = read(value, "name");
  const message = read(value, "message");
  if (
    typeof stack !== "string" ||
    typeof name !== "string" ||
    typeof message !== "string"
  )
    return undefined;
  const header = message === "" ? name : `${name}: ${message}`;
  if (stack === header) return "";
  return stack.startsWith(`${header}\n`)
    ? stack.slice(header.length + 1)
    : undefined;
}
function location(path: string, root: string): string | undefined {
  if (builtinPattern.test(path)) return path;
  const modules = path.lastIndexOf("/node_modules/");
  if (modules >= 0) {
    if (
      !path.startsWith("/") ||
      path.startsWith("file:") ||
      path.split("/").includes("..")
    )
      return undefined;
    const relative = path.slice(modules + 1);
    return packagePattern.test(relative) ? relative : undefined;
  }
  const prefix = root.endsWith("/") ? root : `${root}/`;
  if (!root || !path.startsWith(prefix)) return undefined;
  const relative = path.slice(prefix.length);
  return /^(?:apps|packages)\//.test(relative) &&
    pathPattern.test(relative) &&
    !relative.split("/").includes("..")
    ? relative
    : undefined;
}
function parseFrame(line: string, root: string): ScrubbedFrame | undefined {
  const match = /^ {4}at (?:(.+) \((.+)\)|(.+))$/.exec(line);
  if (!match) return undefined;
  const name = match[1];
  const place = /^(.+):(\d{1,7}):(\d{1,7})$/.exec(match[2] ?? match[3] ?? "");
  if (!place || (name !== undefined && !functionPattern.test(name)))
    return undefined;
  const file = location(place[1], root);
  if (!file) return undefined;
  return {
    ...(name === undefined ? {} : { function: name }),
    file,
    line: Number(place[2]),
    column: Number(place[3]),
  };
}
function framesOf(value: unknown, root: string): ScrubbedFrame[] {
  const text = framesText(value);
  if (!text) return [];
  const frames: ScrubbedFrame[] = [];
  for (const line of text.split("\n")) {
    const frame = parseFrame(line, root);
    if (frame) frames.push(frame);
    if (frames.length >= maxFrames) break;
  }
  return frames;
}
/** Never throws and never reads a message into its output. `root` is the absolute app root
 * whose `apps/` and `packages/` frames may be reported relative to it. */
export function scrubError(value: unknown, root = ""): ScrubbedError {
  try {
    const identity = identify(value);
    if (!isError(value)) return identity;
    const causes = causesOf(value);
    const frames = framesOf(value, root);
    return {
      ...identity,
      ...(causes.length ? { causes } : {}),
      ...(frames.length ? { frames } : {}),
    };
  } catch {
    return { name: "Error" };
  }
}
