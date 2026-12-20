import crypto from "node:crypto";
import { Readable } from "node:stream";
import { ObjectId } from "mongodb";
import { col, COLLECTIONS, getBackupsBucket, getDb } from "./db.js";

export interface BackupRunRecord {
  id: string;
  created_at: string;
  trigger: "scheduled" | "manual";
  triggered_by: string;
  gridfs_file_id: string;
  sha256: string;
  size_bytes: number;
  collection_counts: Record<string, number>;
  gridfs_files_count: number;
  verified: boolean;
  verified_at: string | null;
}

const BACKUP_EXCLUDE_COLLECTIONS = new Set(["backup_runs", "login_attempts"]);
const MAX_BACKUPS_RETAINED = 14;

export async function runDatabaseBackup(
  trigger: "scheduled" | "manual" = "manual",
  triggeredBy = "system",
): Promise<BackupRunRecord> {
  const db = getDb();
  const bucket = getBackupsBucket();

  const snapshotCollections: Record<string, any[]> = {};
  const counts: Record<string, number> = {};

  for (const name of COLLECTIONS) {
    if (BACKUP_EXCLUDE_COLLECTIONS.has(name)) continue;
    const docs = await db.collection(name).find({}, { projection: { _id: 0 } }).toArray();
    snapshotCollections[name] = docs;
    counts[name] = docs.length;
  }

  const fileManifest = await db
    .collection("printdrop_files.files")
    .find({}, { projection: { _id: 1, filename: 1, length: 1, uploadDate: 1, metadata: 1 } })
    .toArray();

  const payload = {
    version: 1,
    database: db.databaseName,
    created_at: new Date().toISOString(),
    collections: snapshotCollections,
    gridfs_manifest: fileManifest.map((f) => ({
      id: String(f._id),
      filename: f.filename,
      length: f.length,
      uploadDate: f.uploadDate,
      metadata: f.metadata || {},
    })),
  };

  const jsonBuffer = Buffer.from(JSON.stringify(payload), "utf8");
  const checksum = crypto.createHash("sha256").update(jsonBuffer).digest("hex");
  const backupId = crypto.randomUUID();
  const fileOid = new ObjectId();
  const filename = `printdrop-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;

  await new Promise<void>((resolve, reject) => {
    const stream = bucket.openUploadStreamWithId(fileOid, filename, {
      metadata: {
        backup_id: backupId,
        sha256: checksum,
        trigger,
        triggered_by: triggeredBy,
        created_at: payload.created_at,
      },
    });
    stream.on("error", reject);
    stream.on("finish", () => resolve());
    Readable.from(jsonBuffer).pipe(stream);
  });

  const record: BackupRunRecord = {
    id: backupId,
    created_at: payload.created_at,
    trigger,
    triggered_by: triggeredBy,
    gridfs_file_id: fileOid.toHexString(),
    sha256: checksum,
    size_bytes: jsonBuffer.length,
    collection_counts: counts,
    gridfs_files_count: fileManifest.length,
    verified: false,
    verified_at: null,
  };

  await col<BackupRunRecord>("backup_runs").insertOne({ ...record });

  // Rotate oldest backups beyond MAX_BACKUPS_RETAINED
  const oldRuns = await col<BackupRunRecord>("backup_runs")
    .find({})
    .sort({ created_at: -1 })
    .skip(MAX_BACKUPS_RETAINED)
    .toArray();
  for (const old of oldRuns) {
    if (ObjectId.isValid(old.gridfs_file_id)) {
      await bucket.delete(new ObjectId(old.gridfs_file_id)).catch(() => undefined);
    }
    await col<BackupRunRecord>("backup_runs").deleteOne({ id: old.id });
  }

  return record;
}

export async function verifyBackupRun(backupId: string): Promise<{
  ok: boolean;
  backup_id: string;
  checksum_match: boolean;
  collections_parsed: number;
  verified_at: string;
}> {
  const run = await col<BackupRunRecord>("backup_runs").findOne({ id: backupId });
  if (!run) {
    throw new Error("Sauvegarde introuvable");
  }
  if (!ObjectId.isValid(run.gridfs_file_id)) {
    throw new Error("Référence GridFS de sauvegarde invalide");
  }
  const bucket = getBackupsBucket();
  const oid = new ObjectId(run.gridfs_file_id);

  const buf = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = bucket.openDownloadStream(oid);
    stream.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks)));
  });

  const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
  const checksumMatch = actualSha === run.sha256;
  const parsed = JSON.parse(buf.toString("utf8"));
  const collectionCount = Object.keys(parsed?.collections || {}).length;
  const verifiedAt = new Date().toISOString();

  await col<BackupRunRecord>("backup_runs").updateOne(
    { id: run.id },
    { $set: { verified: checksumMatch && collectionCount > 0, verified_at: verifiedAt } },
  );

  return {
    ok: checksumMatch && collectionCount > 0,
    backup_id: run.id,
    checksum_match: checksumMatch,
    collections_parsed: collectionCount,
    verified_at: verifiedAt,
  };
}

export async function listBackupRuns(limit = 20): Promise<BackupRunRecord[]> {
  return col<BackupRunRecord>("backup_runs")
    .find({}, { projection: { _id: 0 } })
    .sort({ created_at: -1 })
    .limit(limit)
    .toArray();
}

export function startBackupScheduler(intervalHours: number): NodeJS.Timeout {
  const intervalMs = Math.max(1, intervalHours) * 3600 * 1000;
  const timer = setInterval(() => {
    runDatabaseBackup("scheduled", "scheduler").catch((err) => {
      console.error("[PrintDrop Backup] Scheduled backup failed:", err);
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
