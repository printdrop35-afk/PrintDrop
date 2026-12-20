import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import { validateConfig } from "./server/config.js";
import { closeMongo, connectMongo, ensureCollectionsAndIndexes, seedCatalogDefaultsIfNeeded } from "./server/db.js";
import { startBackupScheduler } from "./server/backup.js";
import { startRetentionScheduler } from "./server/retention.js";
import { csrfProtection, securityHeaders } from "./server/middleware/security.js";
import authRouter from "./server/routes/auth.js";
import publicRouter from "./server/routes/public.js";
import dashboardRouter from "./server/routes/dashboard.js";
import studioAdminRouter from "./server/routes/studio_admin.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function mountFrontend(app: Express, isProd: boolean) {
  if (isProd) {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      configFile: path.resolve(__dirname, "frontend/vite.config.ts"),
      root: path.resolve(__dirname, "frontend"),
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }
}

async function startServer() {
  const validation = validateConfig();

  const app = express();
  app.set("trust proxy", true);
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(express.json({ limit: "10mb" }));
  app.use(cookieParser());

  // When required DB/JWT environment variables are not configured yet:
  // - In production: fail fast cleanly (exit 1).
  // - In development preview: start Vite frontend + 503 maintenance API on the dev port
  //   with ZERO fallback secrets, ZERO mock DB, and ZERO MongoDB connections.
  if (!validation.ok) {
    const missing = (validation as { ok: false; errors: string[]; port: number; isProd: boolean });
    const msg = `PrintDrop configuration incomplete:\n - ${missing.errors.join("\n - ")}`;
    if (missing.isProd) {
      throw new Error(msg);
    }
    console.warn(`[PrintDrop Dev] Starting UI preview without MongoDB connection:\n - ${missing.errors.join("\n - ")}`);

    app.get("/api/health", (_req, res) => {
      res.json({ ok: true, db: "disconnected", awaiting_configuration: true });
    });

    app.use("/api", (_req, res) => {
      res.status(503).json({
        detail: "Base de données et variables de sécurité requises (MONGO_URL, DB_NAME=print-drop-new, JWT_SECRET >= 32 caractères).",
        awaiting_configuration: true,
      });
    });

    await mountFrontend(app, false);
    app.listen(missing.port, "0.0.0.0", () => {
      console.log(`PrintDrop dev preview listening on http://0.0.0.0:${missing.port} (awaiting MongoDB configuration)`);
    });
    return;
  }

  const config = validation.config;

  // Connect to MongoDB (print-drop-new), ensure collections/indexes, and seed catalog defaults only
  const dbCtx = await connectMongo(config);
  await ensureCollectionsAndIndexes(dbCtx.db);
  await seedCatalogDefaultsIfNeeded(dbCtx.db);

  // Start background retention and backup schedulers
  const retentionTimer = startRetentionScheduler(config.retentionHours);
  const backupTimer = startBackupScheduler(config.backupIntervalHours);

  app.use("/api", csrfProtection);

  // API Routes
  app.use("/api/auth", authRouter);
  app.use("/api", publicRouter);
  app.use("/api", dashboardRouter);
  app.use("/api", studioAdminRouter);

  app.get("/api/health", async (_req, res) => {
    try {
      await dbCtx.db.command({ ping: 1 });
      res.json({ ok: true, database: config.dbName, storage: config.storageBackend });
    } catch {
      res.status(503).json({ ok: false, detail: "Base de données indisponible" });
    }
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ detail: "Endpoint introuvable" });
  });

  // Global error handler — never expose internal stack traces to clients
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ detail: "Fichier trop volumineux" });
    }
    const status = Number(err?.status || err?.statusCode || 500);
    if (status >= 500) {
      console.error("[PrintDrop Server Error]", err);
      return res.status(500).json({ detail: "Erreur interne du serveur" });
    }
    return res.status(status).json({ detail: String(err?.message || "Requête invalide") });
  });

  await mountFrontend(app, config.isProd);

  const server = app.listen(config.port, "0.0.0.0", () => {
    console.log(`PrintDrop server listening on http://0.0.0.0:${config.port} (db=${config.dbName}, storage=gridfs)`);
  });

  const shutdown = async () => {
    clearInterval(retentionTimer);
    clearInterval(backupTimer);
    server.close();
    await closeMongo();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

startServer().catch((err) => {
  console.error("Failed to start PrintDrop server:", err instanceof Error ? err.message : err);
  process.exit(1);
});
