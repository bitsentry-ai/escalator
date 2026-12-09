import { resolve } from "node:path";
import { reportStartupFailure } from "./platform/http/startup-error.js";
import type { Express } from "express";
import { createApp } from "./main.js";
import { listenPort } from "./platform/http/listen-port.js";
import { mountStaticWeb } from "./platform/http/static-web.js";
import { processFaults } from "./platform/diagnostics/faults.js";
/** Explicit production entry; importing for compilation/fixtures never starts a server. */
export async function start(): Promise<void> {
  const port = listenPort(process.env.PORT);
  const app = await createApp();
  try {
    await mountStaticWeb(
      app.getHttpAdapter().getInstance() as Express,
      resolve(__dirname, "../public"),
    );
    await app.listen(port, "0.0.0.0");
  } catch (error) {
    await app.close();
    throw error;
  }
}
if (require.main === module) {
  // Observes only: Node still prints the error and exits as before.
  process.on("uncaughtExceptionMonitor", (error) =>
    processFaults.record("process.crashed", {}, error),
  );
  void start().catch(reportStartupFailure);
}
