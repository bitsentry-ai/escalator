import type { Request, Response } from "express";
import { SignalHttp } from "@bitsentry-escalator/features/application";
import { acceptIngress } from "./accept.js";

export class SignalIngestController {
  constructor(private readonly http: SignalHttp) {}
  accept(sourceId: string, req: Request, res: Response) {
    return acceptIngress(req, res, (input) =>
      this.http.accept({ sourceId, ...input }),
    );
  }
}
