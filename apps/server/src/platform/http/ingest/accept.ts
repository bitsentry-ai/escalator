import type { Request, Response } from "express";
/** Takes the raw body off the request, so nothing later can log or parse it. */
export async function acceptIngress(
  req: Request,
  res: Response,
  accept: (input: {
    body: Buffer;
    authorization: string | undefined;
    contentType: string | undefined;
  }) => Promise<{ status: number; body: unknown }>,
): Promise<void> {
  const body: unknown = req.body;
  delete req.body;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!Buffer.isBuffer(body)) {
    res.status(503).json({ error: "unavailable" });
    return;
  }
  const result = await accept({
    body,
    authorization: req.headers.authorization,
    contentType: req.headers["content-type"],
  });
  res.status(result.status).json(result.body);
}
