import crypto from "node:crypto";
import { Readable } from "node:stream";
import { ObjectId } from "mongodb";
import { getFilesBucket } from "./db.js";

const GRIDFS_PREFIX = "gridfs:";

export function sanitizeFilename(name: string, fallbackExt: string): string {
  const cleaned = (name || `document.${fallbackExt}`)
    .replace(/[/\\]/g, "_")
    .replace(/[^\w.\- ()À-ÿ]/g, "_")
    .replace(/\.{2,}/g, ".")
    .trim()
    .slice(0, 120);
  return cleaned || `document.${fallbackExt}`;
}

export function detectImageKind(buf: Buffer): "png" | "jpg" | "webp" {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "jpg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  throw new Error("Format image non pris en charge (PNG, JPG ou WEBP uniquement)");
}

export function assertWindowsExecutable(buf: Buffer): void {
  // Windows PE binaries begin with 'MZ' (0x4D 0x5A)
  if (buf.length < 2 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
    throw new Error("Fichier invalide : seul un exécutable Windows (.exe) est accepté");
  }
}

export async function saveFileBlob(
  data: Buffer,
  kind: string,
  meta: {
    org_id?: string | null;
    shop_id?: string | null;
    doc_id?: string;
    source?: string;
    filename?: string;
    content_type?: string;
  } = {},
): Promise<string> {
  const bucket = getFilesBucket();
  const fileId = new ObjectId();
  const checksum = crypto.createHash("sha256").update(data).digest("hex");
  const safeName = sanitizeFilename(meta.filename || `${fileId.toHexString()}.${kind}`, kind);

  await new Promise<void>((resolve, reject) => {
    const uploadStream = bucket.openUploadStreamWithId(fileId, safeName, {
      metadata: {
        kind,
        sha256: checksum,
        size_bytes: data.length,
        org_id: meta.org_id || null,
        shop_id: meta.shop_id || null,
        doc_id: meta.doc_id || null,
        source: meta.source || "upload",
        content_type: meta.content_type || null,
        uploaded_at: new Date().toISOString(),
      },
    });
    uploadStream.on("error", reject);
    uploadStream.on("finish", () => resolve());
    Readable.from(data).pipe(uploadStream);
  });

  return `${GRIDFS_PREFIX}${fileId.toHexString()}`;
}

function parseStorageKey(storageKey: string): ObjectId | null {
  if (!storageKey || !storageKey.startsWith(GRIDFS_PREFIX)) return null;
  const hex = storageKey.slice(GRIDFS_PREFIX.length);
  if (!ObjectId.isValid(hex)) return null;
  return new ObjectId(hex);
}

export async function fileBlobExists(storageKey: string): Promise<boolean> {
  const oid = parseStorageKey(storageKey);
  if (!oid) return false;
  const bucket = getFilesBucket();
  const found = await bucket.find({ _id: oid }, { limit: 1 }).toArray();
  return found.length > 0;
}

export async function readFileBlob(storageKey: string): Promise<Buffer | null> {
  const oid = parseStorageKey(storageKey);
  if (!oid) return null;
  const bucket = getFilesBucket();
  const existing = await bucket.find({ _id: oid }, { limit: 1 }).toArray();
  if (existing.length === 0) return null;

  return new Promise<Buffer | null>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = bucket.openDownloadStream(oid);
    stream.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    stream.on("error", (err: any) => {
      if (err?.code === "ENOENT" || /FileNotFound/i.test(String(err?.message || ""))) {
        resolve(null);
      } else {
        reject(err);
      }
    });
    stream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

export async function deleteFileBlob(storageKey: string): Promise<boolean> {
  const oid = parseStorageKey(storageKey);
  if (!oid) return false;
  const bucket = getFilesBucket();
  const existing = await bucket.find({ _id: oid }, { limit: 1 }).toArray();
  if (existing.length === 0) return false;
  await bucket.delete(oid);
  return true;
}
