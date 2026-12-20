import { col } from "./db.js";
import { deleteFileBlob } from "./storage.js";
import { nowIso, purgeOrder } from "./store.js";

/**
 * Cleans up expired temporary binary blobs from GridFS while permanently preserving
 * orders, invoices, payments, and audit logs for accounting compliance.
 */
export async function runRetentionCleanup(retentionHours = 24): Promise<{
  purged_unattached_docs: number;
  purged_scan_orders: number;
}> {
  const cutoffIso = new Date(Date.now() - retentionHours * 3600 * 1000).toISOString();

  // 1. Delete abandoned uploaded customer docs not attached to any order after retentionHours
  const orphanDocs = await col("documents")
    .find({ status: "uploaded", order_id: null, created_at: { $lt: cutoffIso } })
    .toArray();

  let purgedDocs = 0;
  for (const doc of orphanDocs) {
    if (doc.storage_key) {
      await deleteFileBlob(doc.storage_key).catch(() => undefined);
    }
    await col("documents").updateOne(
      { id: doc.id },
      { $set: { status: "purged", storage_key: "", purged_at: nowIso() } },
    );
    purgedDocs++;
  }

  // 2. Purge scan delivery files 24h after first download (fixes premature immediate deletion)
  const expiredScans = await col("orders")
    .find({
      service: "scan",
      scan_downloaded_at: { $ne: null, $lt: cutoffIso },
      purged_at: { $in: [null, undefined] },
    })
    .toArray();

  let purgedScans = 0;
  for (const ord of expiredScans) {
    await purgeOrder(ord.id);
    purgedScans++;
  }

  // 3. Purge old login rate-limit failure records older than 24h
  await col("login_attempts").deleteMany({ at: { $lt: Date.now() - 24 * 3600 * 1000 } });

  return { purged_unattached_docs: purgedDocs, purged_scan_orders: purgedScans };
}

export function startRetentionScheduler(retentionHours = 24): NodeJS.Timeout {
  const intervalMs = 60 * 60 * 1000; // Hourly sweep
  const timer = setInterval(() => {
    runRetentionCleanup(retentionHours).catch((err) => {
      console.error("[PrintDrop Retention] Cleanup failed:", err);
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
