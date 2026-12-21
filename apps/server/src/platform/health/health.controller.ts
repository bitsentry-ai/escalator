import type { Response } from "express";
import {
  healthHeaders,
  OperationalHealthHttp,
  type HealthDeployment,
  type OperationalHealthCheck,
} from "@bitsentry-escalator/features/application";
import type { WorkspaceId } from "@bitsentry-escalator/features/contracts";
import type { StandaloneDatabase } from "../database/database.module.js";

export function createOperationalHealthHttp(
  workspaceId: WorkspaceId,
  health: Pick<OperationalHealthCheck, "check">,
  deployment: HealthDeployment,
): OperationalHealthHttp {
  return new OperationalHealthHttp((scope) =>
    scope === workspaceId ? { deployment, health } : undefined,
  );
}

export class OperationalHealthController {
  constructor(
    private readonly http: OperationalHealthHttp,
    private readonly database: Pick<StandaloneDatabase, "workspaceId">,
  ) {}
  live(response: Response) {
    response.set(healthHeaders).status(200).json({ live: true });
  }
  async ready(authorization: string | undefined, response: Response) {
    const result = await this.http.readiness(
      this.database.workspaceId,
      authorization,
    );
    response.set(healthHeaders).status(result.status).json(result.body);
  }
}
