import type { Request, Response } from "express";
import {
  DeploymentHttp,
  type DeploymentHttpRequest,
  type DeploymentHttpResponse,
} from "@bitsentry-escalator/features/application";

export class DeploymentController {
  constructor(private readonly http: DeploymentHttp) {}
  start(req: Request, res: Response) {
    return this.accept((request) => this.http.start(request), req, res);
  }
  finish(id: string, req: Request, res: Response) {
    return this.accept((request) => this.http.finish(id, request), req, res);
  }
  preflight(req: Request, res: Response) {
    return this.accept((request) => this.http.preflight(request), req, res);
  }
  private async accept(
    run: (request: DeploymentHttpRequest) => Promise<DeploymentHttpResponse>,
    req: Request,
    res: Response,
  ) {
    const body: unknown = req.body;
    delete req.body;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (!Buffer.isBuffer(body)) {
      res.status(503).json({ error: "unavailable" });
      return;
    }
    const key = req.headers["idempotency-key"];
    const request = {
      body,
      authorization: req.headers.authorization,
      contentType: req.headers["content-type"],
      idempotencyKey: typeof key === "string" ? key : undefined,
    };
    const result = await run(request);
    if (result.status === 429 || result.status === 503)
      res.setHeader("Retry-After", "1");
    res.status(result.status).json(result.body);
  }
}
