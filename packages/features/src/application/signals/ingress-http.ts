import { SignalIngressError } from "./ingest.js";
export type IngressHttpResponse<T> =
  | { status: 200 | 202; body: T }
  | {
      status: 400 | 401 | 413 | 415 | 503;
      body: {
        error:
          | "invalid_input"
          | "invalid_token"
          | "body_too_large"
          | "unsupported_content_type"
          | "unavailable";
      };
    };
function ingressErrorStatus(code: string): 401 | 413 | 400 {
  if (code === "invalid_token") return 401;
  if (code === "body_too_large") return 413;
  return 400;
}
export async function ingressResponse<
  T extends { state: "accepted" | "duplicate" },
>(accept: () => Promise<T>): Promise<IngressHttpResponse<T>> {
  try {
    const body = await accept();
    return { status: body.state === "accepted" ? 202 : 200, body };
  } catch (error) {
    if (error instanceof SignalIngressError)
      return {
        status: ingressErrorStatus(error.code),
        body: { error: error.code },
      };
    // Never expose database, provider, source-existence or credential details.
    return { status: 503, body: { error: "unavailable" } };
  }
}
