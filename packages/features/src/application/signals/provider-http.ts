import { SIGNAL_INGRESS_MAX_BYTES } from "../../contracts/index.js";
import { isJsonContentType } from "../json.js";
import { ingressResponse, type IngressHttpResponse } from "./ingress-http.js";
import { ProviderIntake, type ProviderDelivery } from "./provider-ingest.js";

export interface ProviderHttpRequest extends ProviderDelivery {
  contentType: string | undefined;
}
export type ProviderHttpResponse = IngressHttpResponse<{
  state: "accepted" | "duplicate";
  signalIds: string[];
}>;
/** Host parsers enforce streaming bounds; this facade preserves the original bytes. */
export class ProviderHttp {
  constructor(private readonly intake: ProviderIntake) {}
  async accept(request: ProviderHttpRequest): Promise<ProviderHttpResponse> {
    if (!isJsonContentType(request.contentType))
      return { status: 415, body: { error: "unsupported_content_type" } };
    if (request.body.byteLength > SIGNAL_INGRESS_MAX_BYTES)
      return { status: 413, body: { error: "body_too_large" } };
    return ingressResponse(() => this.intake.accept(request));
  }
}
