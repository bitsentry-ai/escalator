import type { WorkspaceId } from "../../contracts/index.js";
import { SignalIntake, bearerSignalToken, parseSignalBody } from "./ingest.js";
import { isJsonContentType } from "../json.js";
import { ingressResponse, type IngressHttpResponse } from "./ingress-http.js";
import type { SignalRepository } from "./ports.js";

export interface SignalHttpRequest {
  sourceId: string;
  authorization: string | undefined;
  contentType: string | undefined;
  /** The host must enforce the byte limit while streaming before constructing this buffer. */
  body: Uint8Array;
}
export type SignalHttpResponse = IngressHttpResponse<{
  state: "accepted" | "duplicate";
  signalId: string;
}>;
/** Framework-neutral machine ingress; no cookie session or request-selected tenant. */
export class SignalHttp {
  private readonly intake: SignalIntake;
  constructor(
    repository: SignalRepository,
    allowedWorkspace: (scope: WorkspaceId) => boolean,
  ) {
    this.intake = new SignalIntake({
      transaction: (scope, work) => repository.transaction(scope, work),
      async findTokenContext(hash) {
        const context = await repository.findTokenContext(hash);
        return context && allowedWorkspace(context.workspaceId)
          ? context
          : undefined;
      },
    });
  }
  async accept(request: SignalHttpRequest): Promise<SignalHttpResponse> {
    if (!isJsonContentType(request.contentType))
      return { status: 415, body: { error: "unsupported_content_type" } };
    const token = bearerSignalToken(request.authorization);
    if (!token) return { status: 401, body: { error: "invalid_token" } };
    return ingressResponse(async () =>
      this.intake.accept(
        request.sourceId,
        token,
        parseSignalBody(request.body),
      ),
    );
  }
}
