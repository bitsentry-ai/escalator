import type { Request, Response } from "express";
import { SignalHttp } from "@bitsentry-escalator/features/application";

export class SignalIngestController {
  constructor(private readonly http: SignalHttp) {}
  async accept(sourceId: string, req: Request, res: Response) {
    const body: unknown = req.body;
    delete req.body;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (!Buffer.isBuffer(body)) {
      res.status(503).json({ error: "unavailable" });
      return;
    }
    const result = await this.http.accept({
      sourceId,
      body,
      authorization: req.headers.authorization,
      contentType: req.headers["content-type"],
    });
    res.status(result.status).json(result.body);
  }
}
