import { GridFSBucket, MongoClient, type Collection, type Db, type Document } from "mongodb";
import type { AppConfig } from "./config.js";

export interface DatabaseContext {
  client: MongoClient;
  db: Db;
  filesBucket: GridFSBucket;
  backupsBucket: GridFSBucket;
}

let ctx: DatabaseContext | null = null;

export const COLLECTIONS = [
  "users",
  "organizations",
  "memberships",
  "shops",
  "documents",
  "orders",
  "payments",
  "plans",
  "platform_settings",
  "agent_release",
  "invoices",
  "printers",
  "agents",
  "agent_commands",
  "print_jobs",
  "pairing_codes",
  "scan_sessions",
  "scan_pages",
  "studio_assets",
  "studio_designs",
  "studio_usage",
  "design_requests",
  "audit_logs",
  "contact_messages",
  "notification_jobs",
  "login_attempts",
  "backup_runs",
] as const;

export type CollectionName = (typeof COLLECTIONS)[number];

export function getDb(): Db {
  if (!ctx) {
    throw new Error("MongoDB is not initialized — call connectMongo() during server startup");
  }
  return ctx.db;
}

export function getFilesBucket(): GridFSBucket {
  if (!ctx) {
    throw new Error("GridFS files bucket is not initialized");
  }
  return ctx.filesBucket;
}

export function getBackupsBucket(): GridFSBucket {
  if (!ctx) {
    throw new Error("GridFS backups bucket is not initialized");
  }
  return ctx.backupsBucket;
}

export function col<T extends Document = Document>(name: CollectionName): Collection<T> {
  return getDb().collection<T>(name);
}

export async function connectMongo(config: AppConfig): Promise<DatabaseContext> {
  if (ctx) return ctx;
  const client = new MongoClient(config.mongoUrl, {
    maxPoolSize: 20,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
  });
  await client.connect();
  const db = client.db(config.dbName);
  await db.command({ ping: 1 });
  const filesBucket = new GridFSBucket(db, { bucketName: "printdrop_files" });
  const backupsBucket = new GridFSBucket(db, { bucketName: "printdrop_backups" });
  ctx = { client, db, filesBucket, backupsBucket };
  return ctx;
}

export async function closeMongo(): Promise<void> {
  if (!ctx) return;
  await ctx.client.close();
  ctx = null;
}

export async function ensureCollectionsAndIndexes(db: Db): Promise<void> {
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  for (const name of COLLECTIONS) {
    if (!existing.has(name)) {
      await db.createCollection(name);
    }
  }

  await db.collection("users").createIndex({ id: 1 }, { unique: true });
  await db.collection("users").createIndex({ email: 1 }, { unique: true });
  // Enforce at most one active superadmin account in the database.
  await db
    .collection("users")
    .createIndex(
      { platform_role: 1 },
      { unique: true, partialFilterExpression: { platform_role: "superadmin" }, name: "uniq_single_superadmin" },
    );

  await db.collection("organizations").createIndex({ id: 1 }, { unique: true });
  await db.collection("organizations").createIndex({ owner_id: 1 });

  await db.collection("memberships").createIndex({ id: 1 }, { unique: true });
  await db.collection("memberships").createIndex({ org_id: 1, user_id: 1 }, { unique: true });
  await db.collection("memberships").createIndex({ user_id: 1, active: 1 });

  await db.collection("shops").createIndex({ id: 1 }, { unique: true });
  await db.collection("shops").createIndex({ slug: 1 }, { unique: true });
  await db.collection("shops").createIndex({ org_id: 1 });

  await db.collection("documents").createIndex({ id: 1 }, { unique: true });
  await db.collection("documents").createIndex({ org_id: 1, shop_id: 1, status: 1 });
  await db.collection("documents").createIndex({ order_id: 1 });
  await db.collection("documents").createIndex({ status: 1, created_at: 1 });

  await db.collection("orders").createIndex({ id: 1 }, { unique: true });
  await db.collection("orders").createIndex({ org_id: 1, shop_id: 1, created_at: -1 });
  await db.collection("orders").createIndex({ code: 1, status: 1 });
  await db.collection("orders").createIndex({ delivery_token: 1 }, { sparse: true });
  await db.collection("orders").createIndex({ service: 1, scan_downloaded_at: 1, purged_at: 1 });

  await db.collection("payments").createIndex({ id: 1 }, { unique: true });
  await db.collection("payments").createIndex({ org_id: 1, shop_id: 1, created_at: -1 });

  await db.collection("plans").createIndex({ code: 1 }, { unique: true });
  await db.collection("platform_settings").createIndex({ _key: 1 }, { unique: true });
  await db.collection("agent_release").createIndex({ _key: 1 }, { unique: true });

  await db.collection("invoices").createIndex({ id: 1 }, { unique: true });
  await db.collection("invoices").createIndex({ org_id: 1, created_at: -1 });

  await db.collection("printers").createIndex({ id: 1 }, { unique: true });
  await db.collection("printers").createIndex({ org_id: 1, shop_id: 1 });

  await db.collection("agents").createIndex({ id: 1 }, { unique: true });
  await db.collection("agents").createIndex({ org_id: 1, shop_id: 1 });

  await db.collection("agent_commands").createIndex({ id: 1 }, { unique: true });
  await db.collection("agent_commands").createIndex({ org_id: 1, agent_id: 1 });

  await db.collection("print_jobs").createIndex({ id: 1 }, { unique: true });
  await db.collection("print_jobs").createIndex({ org_id: 1, shop_id: 1, created_at: -1 });

  await db.collection("pairing_codes").createIndex({ id: 1 }, { unique: true });
  await db.collection("pairing_codes").createIndex({ code: 1 });

  await db.collection("scan_sessions").createIndex({ id: 1 }, { unique: true });
  await db.collection("scan_sessions").createIndex({ org_id: 1, created_at: -1 });
  await db.collection("scan_pages").createIndex({ id: 1 }, { unique: true });
  await db.collection("scan_pages").createIndex({ session_id: 1, index: 1 });

  await db.collection("studio_assets").createIndex({ id: 1 }, { unique: true });
  await db.collection("studio_assets").createIndex({ org_id: 1, shop_id: 1 });

  await db.collection("studio_designs").createIndex({ id: 1 }, { unique: true });
  await db.collection("studio_designs").createIndex({ org_id: 1, shop_id: 1, updated_at: -1 });

  await db.collection("studio_usage").createIndex({ key: 1 }, { unique: true });

  await db.collection("design_requests").createIndex({ id: 1 }, { unique: true });
  await db.collection("design_requests").createIndex({ org_id: 1, shop_id: 1, created_at: -1 });

  await db.collection("audit_logs").createIndex({ id: 1 }, { unique: true });
  await db.collection("audit_logs").createIndex({ org_id: 1, at: -1 });
  await db.collection("audit_logs").createIndex({ at: -1 });

  await db.collection("contact_messages").createIndex({ id: 1 }, { unique: true });
  await db.collection("contact_messages").createIndex({ created_at: -1 });

  await db.collection("notification_jobs").createIndex({ order_id: 1 });

  await db.collection("login_attempts").createIndex({ email: 1, at: -1 });
  await db.collection("backup_runs").createIndex({ id: 1 }, { unique: true });
  await db.collection("backup_runs").createIndex({ created_at: -1 });
}

/**
 * Seeds ONLY non-sensitive SaaS catalog defaults (plans, platform settings, agent release metadata).
 * Never inserts demo users, demo organizations, demo shops, demo passwords, or demo orders.
 */
export async function seedCatalogDefaultsIfNeeded(db: Db): Promise<void> {
  const defaultPlans = [
    {
      code: "starter",
      name: "Starter",
      description: "Pour un point de vente indépendant",
      sort: 1,
      prices_ht: { monthly: 1900, yearly: 19000 },
      max_shops: 1,
      max_staff: 3,
      active: true,
      features: [
        "PRINTER 1",
        "3 comptes employés",
        "QR code & portail client",
        "Tarifs personnalisés",
        "Rapport quotidien par e-mail",
      ],
    },
    {
      code: "pro",
      name: "Professional",
      description: "Pour les boutiques avec impression automatique",
      sort: 2,
      prices_ht: { monthly: 3900, yearly: 39000 },
      max_shops: 3,
      max_staff: 10,
      active: true,
      features: [
        "PRINTER 3",
        "10 comptes employés",
        "Agent d'impression Windows",
        "Alertes e-mail / SMS clients",
        "Alertes papier & imprimantes",
      ],
    },
    {
      code: "business",
      name: "Business",
      description: "Pour les réseaux de boutiques",
      sort: 3,
      prices_ht: { monthly: 7900, yearly: 79000 },
      max_shops: 10,
      max_staff: 50,
      active: true,
      features: [
        "PRINTER 10",
        "50 comptes employés",
        "Tarifs différents par boutique",
        "Journal d'audit complet",
        "Support prioritaire",
      ],
    },
  ];

  for (const plan of defaultPlans) {
    await db.collection("plans").updateOne({ code: plan.code }, { $setOnInsert: plan }, { upsert: true });
  }

  await db.collection("platform_settings").updateOne(
    { _key: "default" },
    {
      $setOnInsert: {
        _key: "default",
        shop_vat_rate_bp: 2000,
        subscription_vat_rate_bp: 2000,
        trial_days: 14,
        grace_days: 7,
        company_name: "PrintDrop",
        company_address: "",
        company_siret: "",
        company_vat_number: "",
        company_email: "",
        superadmin_locked: false,
        superadmin_locked_at: null,
      },
    },
    { upsert: true },
  );

  await db.collection("agent_release").updateOne(
    { _key: "default" },
    {
      $setOnInsert: {
        _key: "default",
        url: (process.env.AGENT_DOWNLOAD_URL || "").trim(),
        external_url: (process.env.AGENT_DOWNLOAD_URL || "").trim(),
        file_key: "",
        filename: "PrintDrop-Setup-0.5.1.exe",
        sha256: "",
        size_bytes: 0,
        version: (process.env.AGENT_VERSION || "0.5.1").trim(),
        notes: "Agent Windows PrintDrop — impression directe et numérisation WIA.",
        updated_at: null,
      },
    },
    { upsert: true },
  );
}
