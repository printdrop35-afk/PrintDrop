import { csrfHeaders } from "@/lib/api";
import type { AssetOut } from "@/lib/studio-types";

/** Multipart upload (the JSON helpers in lib/api.ts don't send FormData); relative /api path, cookie auth. */
export async function uploadAsset(shopId: string, file: File): Promise<AssetOut> {
  const fd = new FormData();
  fd.append("file", file);
  const r = await fetch(`/api/shops/${shopId}/studio/assets`, {
    method: "POST",
    body: fd,
    headers: csrfHeaders(),
    credentials: "include",
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof body.detail === "string" ? body.detail : "Import impossible");
  return body as AssetOut;
}
