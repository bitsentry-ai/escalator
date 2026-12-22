import type { Request, Response } from "express";
import { DeploymentWatchHttp } from "@bitsentry-escalator/features/application";

export class DeploymentWatchController {
  constructor(private readonly http: DeploymentWatchHttp) {}
  async read(id: string, req: Request, res: Response) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const result = await this.http.read(id, req.headers.authorization);
    if (result.status === 429 || result.status === 503)
      res.setHeader("Retry-After", "1");
    res.status(result.status).json(result.body);
  }
}
