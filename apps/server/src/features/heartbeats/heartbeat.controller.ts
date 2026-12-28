import type { Request, Response } from "express";
import { HeartbeatHttp } from "@bitsentry-escalator/features/application";
import { acceptIngress } from "../../platform/http/ingest/accept.js";

export class HeartbeatIngestController {
  constructor(private readonly http: HeartbeatHttp) {}
  accept(probeId: string, req: Request, res: Response) {
    return acceptIngress(req, res, (input) =>
      this.http.accept({ probeId, ...input }),
    );
  }
}
