import type { Request, Response } from "express";
import {
  ProviderHttp,
  type ProviderRoute,
} from "@bitsentry-escalator/features/application";

export class ProviderIngestController {
  constructor(private readonly http: ProviderHttp) {}
  async accept(
    provider: ProviderRoute,
    reference: string,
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
    const controller = new AbortController();
    const abort = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.once("aborted", abort);
    res.once("close", abort);
    const timer = setTimeout(() => controller.abort(), 10_000);
    timer.unref();
    const header = (name: string) => {
      const value = req.headers[name];
      return typeof value === "string" ? value : undefined;
    };
    try {
      const result = await this.http.accept({
        provider,
        reference,
        body,
        signal: controller.signal,
        authorization: req.headers.authorization,
        contentType: req.headers["content-type"],
        signature: header(
          provider === "sentry"
            ? "sentry-hook-signature"
            : "x-grafana-alerting-signature",
        ),
        timestamp: header("x-grafana-alerting-timestamp"),
      });
      if (!res.destroyed) res.status(result.status).json(result.body);
    } finally {
      body.fill(0);
      clearTimeout(timer);
      req.off("aborted", abort);
      res.off("close", abort);
    }
  }
}
