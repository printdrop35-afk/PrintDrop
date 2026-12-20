export interface AppConfig {
  port: number;
  isProd: boolean;
  mongoUrl: string;
  dbName: string;
  jwtSecret: string;
  adminSetupToken: string;
  storageBackend: "gridfs";
  appTz: string;
  studioAiDailyLimit: number;
  retentionHours: number;
  backupIntervalHours: number;
}

export type ConfigValidationResult =
  | { ok: true; config: AppConfig }
  | { ok: false; errors: string[]; port: number; isProd: boolean };

const FORBIDDEN_SECRET_PATTERNS = [
  "change-me",
  "dev-secret",
  "placeholder",
  "your_username",
  "your_password",
  "example",
];

let cachedConfig: AppConfig | null = null;

function hasForbiddenPlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  return FORBIDDEN_SECRET_PATTERNS.some((p) => lower.includes(p));
}

export function validateConfig(): ConfigValidationResult {
  if (cachedConfig) return { ok: true, config: cachedConfig };

  const portRaw = Number(process.env.PORT || 3000);
  const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 3000;
  const isProd = process.env.NODE_ENV === "production";
  const errors: string[] = [];

  const mongoUrl = (process.env.MONGO_URL || "").trim();
  if (!mongoUrl) {
    errors.push("MONGO_URL is required");
  } else if (!/^mongodb(\+srv)?:\/\/.+/.test(mongoUrl)) {
    errors.push("MONGO_URL must start with mongodb:// or mongodb+srv://");
  } else if (hasForbiddenPlaceholder(mongoUrl)) {
    errors.push("MONGO_URL contains placeholder credentials (replace YOUR_USERNAME/YOUR_PASSWORD)");
  }

  const dbName = (process.env.DB_NAME || "").trim();
  if (!dbName) {
    errors.push("DB_NAME is required (expected: print-drop-new)");
  } else if (dbName === "print-drop-6-app") {
    errors.push("DB_NAME must not reference legacy database print-drop-6-app; use print-drop-new");
  } else if (dbName !== "print-drop-new") {
    errors.push("DB_NAME must be set to print-drop-new");
  }

  const jwtSecret = (process.env.JWT_SECRET || "").trim();
  if (!jwtSecret) {
    errors.push("JWT_SECRET is required");
  } else if (jwtSecret.length < 32) {
    errors.push("JWT_SECRET must be at least 32 characters long");
  } else if (hasForbiddenPlaceholder(jwtSecret)) {
    errors.push("JWT_SECRET must not use a development or placeholder value");
  }

  const storageBackendRaw = (process.env.STORAGE_BACKEND || "gridfs").trim().toLowerCase();
  if (storageBackendRaw !== "gridfs") {
    errors.push("STORAGE_BACKEND must be 'gridfs'");
  }

  if (errors.length > 0) {
    return { ok: false, errors, port, isProd };
  }

  const studioAiDailyLimit = Math.max(1, Number(process.env.STUDIO_AI_DAILY_LIMIT || 100) || 100);
  const retentionHours = Math.max(1, Number(process.env.RETENTION_HOURS || 24) || 24);
  const backupIntervalHours = Math.max(1, Number(process.env.BACKUP_INTERVAL_HOURS || 24) || 24);

  cachedConfig = {
    port,
    isProd,
    mongoUrl,
    dbName,
    jwtSecret,
    adminSetupToken: (process.env.ADMIN_SETUP_TOKEN || "").trim(),
    storageBackend: "gridfs",
    appTz: (process.env.APP_TZ || "Europe/Paris").trim() || "Europe/Paris",
    studioAiDailyLimit,
    retentionHours,
    backupIntervalHours,
  };

  return { ok: true, config: cachedConfig };
}

export function loadConfig(): AppConfig {
  const res = validateConfig();
  if (!res.ok) {
    const failed = res as { ok: false; errors: string[] };
    throw new Error(`Invalid PrintDrop environment configuration:\n - ${failed.errors.join("\n - ")}`);
  }
  return res.config;
}

export function getJwtSecret(): string {
  return loadConfig().jwtSecret;
}

export function getAppTz(): string {
  return (process.env.APP_TZ || cachedConfig?.appTz || "Europe/Paris").trim() || "Europe/Paris";
}

export function getAiDailyLimit(): number {
  const n = Number(process.env.STUDIO_AI_DAILY_LIMIT || cachedConfig?.studioAiDailyLimit || 100);
  return Number.isFinite(n) && n > 0 ? n : 100;
}
