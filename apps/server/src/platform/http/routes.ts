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

const wrap =
  (fn: (req: Request, res: Response) => unknown) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };

const param = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? (value[0] ?? "") : (value ?? "");

export function mountHttpRoutes(
  app: Express,
  controllers: HttpControllers,
): void {
  app.get("/health/live", (_req, res) => controllers.health.live(res));
  app.get(
    "/health/ready",
    wrap((req, res) =>
      controllers.health.ready(req.headers.authorization, res),
    ),
  );

  app.post(
    "/v1/ingest/:sourceId",
    wrap((req, res) =>
      controllers.ingest.accept(param(req.params.sourceId), req, res),
    ),
  );
  app.post(
    "/v1/ingest/providers/:provider/:reference",
    wrap((req, res) =>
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
    wrap((req, res) =>
      controllers.heartbeats.accept(param(req.params.probeId), req, res),
    ),
  );

  app.post(
    "/v1/deploys/start",
    wrap((req, res) => controllers.deployments.start(req, res)),
  );
  app.post(
    "/v1/deploys/:id/finish",
    wrap((req, res) =>
      controllers.deployments.finish(param(req.params.id), req, res),
    ),
  );
  app.post(
    "/v1/deploys/preflight",
    wrap((req, res) => controllers.deployments.preflight(req, res)),
  );
  app.get(
    "/v1/deploys/:id/watch",
    wrap((req, res) =>
      controllers.deploymentWatch.read(param(req.params.id), req, res),
    ),
  );

  app.get("/ack/assets/client.js", (_req, res) => controllers.ack.asset(res));
  app.get("/ack/:workspaceId/assets/client.js", (_req, res) =>
    controllers.ack.asset(res),
  );
  app.get("/ack/:workspaceId", (_req, res) => controllers.ack.view(res));
  app.get(
    "/ack/:workspaceId/state",
    wrap(async (req, res) => {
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
    wrap(async (req, res) => {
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
      message: `Cannot ${req.method} ${req.path}`,
      error: "Not Found",
      statusCode: 404,
    });
  });

  app.use(
    (_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (res.headersSent) return;
      res.status(500).json({
        statusCode: 500,
        message: "Internal server error",
      });
    },
  );
}
