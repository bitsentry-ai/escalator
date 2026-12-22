import { STATUS_CODES } from "node:http";
import type { Express, NextFunction, Request, Response } from "express";
import type { ProviderRoute } from "@bitsentry-escalator/features/application";
import type { OperationalHealthController } from "../health/health.controller.js";
import type { SignalIngestController } from "./ingest/ingest.controller.js";
import type { ProviderIngestController } from "./ingest/provider.controller.js";
import type { EscalatorAcknowledgementController } from "./ack/ack.controller.js";
import type { HeartbeatIngestController } from "../../features/heartbeats/heartbeat.controller.js";
import type { DeploymentController } from "../../features/deploy/deploy.controller.js";
import type { DeploymentWatchController } from "../../features/deploy/watch.controller.js";

export interface HttpControllers {
  health: OperationalHealthController;
  ingest: SignalIngestController;
  providerIngest: ProviderIngestController;
  heartbeats: HeartbeatIngestController;
  deployments: DeploymentController;
  deploymentWatch: DeploymentWatchController;
  ack: EscalatorAcknowledgementController;
}

export type HttpRouteErrorReporter = (error: unknown, route: string) => void;

const wrap =
  (route: string, fn: (req: Request, res: Response) => unknown) =>
  (req: Request, res: Response, next: NextFunction) => {
    res.locals.escalatorRoute = route;
    Promise.resolve(fn(req, res)).catch(next);
  };

const param = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? (value[0] ?? "") : (value ?? "");

function clientErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate =
    (error as { statusCode?: unknown; status?: unknown }).statusCode ??
    (error as { status?: unknown }).status;
  return typeof candidate === "number" &&
    Number.isInteger(candidate) &&
    candidate >= 400 &&
    candidate < 500
    ? candidate
    : undefined;
}

const routeOf = (res: Response): string =>
  typeof res.locals.escalatorRoute === "string"
    ? res.locals.escalatorRoute
    : "http.unknown";

export function mountHttpRoutes(
  app: Express,
  controllers: HttpControllers,
  onError?: HttpRouteErrorReporter,
): void {
  app.get(
    "/health/live",
    wrap("http.health", (_req, res) => controllers.health.live(res)),
  );
  app.get(
    "/health/ready",
    wrap("http.health", (req, res) =>
      controllers.health.ready(req.headers.authorization, res),
    ),
  );

  app.post(
    "/v1/ingest/:sourceId",
    wrap("http.ingest", (req, res) =>
      controllers.ingest.accept(param(req.params.sourceId), req, res),
    ),
  );
  app.post(
    "/v1/ingest/providers/:provider/:reference",
    wrap("http.providerIngest", (req, res) =>
      controllers.providerIngest.accept(
        param(req.params.provider) as ProviderRoute,
        param(req.params.reference),
        req,
        res,
      ),
    ),
  );
  app.post(
    "/v1/heartbeats/:probeId",
    wrap("http.heartbeats", (req, res) =>
      controllers.heartbeats.accept(param(req.params.probeId), req, res),
    ),
  );

  app.post(
    "/v1/deploys/start",
    wrap("http.deployments", (req, res) => controllers.deployments.start(req, res)),
  );
  app.post(
    "/v1/deploys/:id/finish",
    wrap("http.deployments", (req, res) =>
      controllers.deployments.finish(param(req.params.id), req, res),
    ),
  );
  app.post(
    "/v1/deploys/preflight",
    wrap("http.deployments", (req, res) =>
      controllers.deployments.preflight(req, res),
    ),
  );
  app.get(
    "/v1/deploys/:id/watch",
    wrap("http.deploymentWatch", (req, res) =>
      controllers.deploymentWatch.read(param(req.params.id), req, res),
    ),
  );

  app.get(
    "/ack/assets/client.js",
    wrap("http.ack", (_req, res) => controllers.ack.asset(res)),
  );
  app.get(
    "/ack/:workspaceId/assets/client.js",
    wrap("http.ack", (_req, res) => controllers.ack.asset(res)),
  );
  app.get(
    "/ack/:workspaceId",
    wrap("http.ack", (_req, res) => controllers.ack.view(res)),
  );
  // GET previews only; it must never acknowledge a page.
  app.get(
    "/ack/:workspaceId/state",
    wrap("http.ack", async (req, res) => {
      const body = await controllers.ack.preview(
        param(req.params.workspaceId),
        req.headers.authorization,
        res,
      );
      res.status(200).json(body);
    }),
  );
  app.post(
    "/ack/:workspaceId/state",
    wrap("http.ack", async (req, res) => {
      const body = await controllers.ack.acknowledge(
        param(req.params.workspaceId),
        req.headers.authorization,
        res,
      );
      res.status(201).json(body);
    }),
  );

  app.use((req, res) => {
    res.status(404).json({
      message: `Cannot ${req.method} ${req.originalUrl}`,
      error: "Not Found",
      statusCode: 404,
    });
  });

  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const status = clientErrorStatus(err);
      if (status === undefined) onError?.(err, routeOf(res));
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (status !== undefined) {
        res.status(status).json({
          statusCode: status,
          message: STATUS_CODES[status] ?? "Bad Request",
        });
        return;
      }
      res.status(500).json({
        statusCode: 500,
        message: "Internal server error",
      });
    },
  );
}
