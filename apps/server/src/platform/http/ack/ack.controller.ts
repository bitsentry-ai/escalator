import { readFileSync } from "node:fs";
import type { Response } from "express";
import {
  AcknowledgementHttp,
  acknowledgementHeaders,
  acknowledgementHtml,
} from "@bitsentry-escalator/features/application";

export class EscalatorAcknowledgementController {
  private readonly script = readFileSync(
    require.resolve("@bitsentry-escalator/features/ack-assets"),
    "utf8",
  );
  constructor(private readonly http: AcknowledgementHttp) {}
  asset(response: Response) {
    response
      .set(acknowledgementHeaders)
      .type("application/javascript")
      .send(this.script);
  }
  view(response: Response) {
    response.set(acknowledgementHeaders).type("html").send(acknowledgementHtml);
  }
  preview(
    scope: string,
    authorization: string | undefined,
    response: Response,
  ) {
    response.set(acknowledgementHeaders);
    return this.http.execute("GET", scope, authorization);
  }
  acknowledge(
    scope: string,
    authorization: string | undefined,
    response: Response,
  ) {
    response.set(acknowledgementHeaders);
    return this.http.execute("POST", scope, authorization);
  }
}
