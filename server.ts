import { createServer } from "node:http";
import fs from "node:fs";
import path from "node:path";
import next from "next";
import { closeDb, getDb } from "./src/server/db";
import { startSimulator, stopSimulator } from "./src/server/simulator";
import { initBus } from "./src/server/bus";
import { closeRedis } from "./src/server/redis";
import { attachWebSocketHub, type NextUpgradeHandler } from "./src/server/ws-hub";

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);

function projectDir(): string {
  const candidates = [path.resolve(__dirname, ".."), __dirname, process.cwd()];
  return candidates.find((dir) => fs.existsSync(path.join(dir, "src", "app"))) ?? process.cwd();
}

async function main() {
  const app = next({ dev, hostname, port, dir: projectDir() });
  const handle = app.getRequestHandler();
  await app.prepare();

  // Initialise schema, seed accounts and the demo match before accepting traffic.
  getDb();
  initBus();

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error("[server] request failed", err);
      if (!res.headersSent) res.statusCode = 500;
      if (!res.writableEnded) res.end("Internal Server Error");
    });
  });

  let nextUpgrade: NextUpgradeHandler | undefined;
  try {
    const candidate = app.getUpgradeHandler();
    if (typeof candidate === "function") nextUpgrade = candidate as unknown as NextUpgradeHandler;
  } catch {
    nextUpgrade = undefined;
  }

  const hub = attachWebSocketHub(server, nextUpgrade);

  server.on("error", (err) => {
    console.error("[server] listener error", err);
    process.exitCode = 1;
  });

  server.listen(port, hostname, () => {
    console.log(`[server] Krikbuzz Live (${dev ? "dev" : "production"}) on http://${hostname}:${port}`);
    startSimulator();
  });

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`[server] ${signal} received, shutting down`);
    const released = stopSimulator();
    hub.close();
    server.close(() => {
      released
        .catch(() => undefined)
        .finally(() => closeRedis())
        .finally(() => {
          closeDb();
          process.exit(0);
        });
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[server] failed to start", err);
  process.exit(1);
});
