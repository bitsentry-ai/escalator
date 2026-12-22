import type { Request, Response } from "express";
import { HeartbeatHttp } from "@bitsentry-escalator/features/application";

export class HeartbeatIngestController {
  constructor(private readonly http: HeartbeatHttp) {}
  async accept(probeId: string, req: Request, res: Response) {
    const body: unknown = req.body;
    delete req.body;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (!Buffer.isBuffer(body)) {
      res.status(503).json({ error: "unavailable" });
      return;
    }
    const result = await this.http.accept({
      probeId,
      body,
      authorization: req.headers.authorization,
      contentType: req.headers["content-type"],
    });
    res.status(result.status).json(result.body);
  }
}
