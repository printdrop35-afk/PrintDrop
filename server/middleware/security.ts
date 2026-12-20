import crypto from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";

export const CSRF_COOKIE_NAME = "pd_csrf";
export const CSRF_HEADER_NAME = "x-csrf-token";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<any> | any): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
}

export function isHttpsReq(req: Request): boolean {
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "http").split(",")[0].trim();
  return proto === "https";
}

export function ensureCsrfCookie(req: Request, res: Response): string {
  const existing = String(req.cookies?.[CSRF_COOKIE_NAME] || "").trim();
  if (existing.length >= 24) return existing;
  const token = crypto.randomBytes(24).toString("base64url");
  const secure = isHttpsReq(req);
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: false,
    secure,
    sameSite: secure ? "none" : "lax",
    maxAge: 400 * 24 * 3600 * 1000,
    path: "/",
  });
  return token;
}

export function csrfProtection(req: Request, res: Response, next: NextFunction) {
  // Always issue CSRF cookie if absent on GET/HEAD so legitimate SPA visitors receive a token
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
    if (req.path.startsWith("/api")) {
      ensureCsrfCookie(req, res);
    }
    return next();
  }

  // Enforce Origin/Referer match whenever Origin or Referer is supplied by a browser
  const reqHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  const originHeader = String(req.headers.origin || "").trim();
  const refererHeader = String(req.headers.referer || "").trim();

  if (originHeader && reqHost) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (originHost !== reqHost) {
        return res.status(403).json({ detail: "Origine de requête refusée (protection CSRF)" });
      }
    } catch {
      return res.status(403).json({ detail: "En-tête Origin invalide" });
    }
  } else if (refererHeader && reqHost) {
    try {
      const refHost = new URL(refererHeader).host.toLowerCase();
      if (refHost !== reqHost) {
        return res.status(403).json({ detail: "Référent de requête refusé (protection CSRF)" });
      }
    } catch {
      return res.status(403).json({ detail: "En-tête Referer invalide" });
    }
  }

  // Whenever an authenticated session cookie is attached on a mutating route, require double-submit CSRF token match.
  // Public unauthenticated endpoints without pd_session still verify Origin/Referer above + rate limits.
  const hasSessionCookie = Boolean(req.cookies?.pd_session);
  if (hasSessionCookie) {
    const cookieToken = String(req.cookies?.[CSRF_COOKIE_NAME] || "");
    const headerToken = String(req.headers[CSRF_HEADER_NAME] || "");
    if (!cookieToken || !headerToken || cookieToken.length !== headerToken.length) {
      return res.status(403).json({ detail: "Jeton CSRF manquant ou expiré — rechargez la page" });
    }
    try {
      if (!crypto.timingSafeEqual(Buffer.from(cookieToken), Buffer.from(headerToken))) {
        return res.status(403).json({ detail: "Jeton CSRF invalide — rechargez la page" });
      }
    } catch {
      return res.status(403).json({ detail: "Jeton CSRF invalide" });
    }
  }

  return next();
}

// ---------- Sliding-window per-IP rate limiter ----------
interface RateBucket {
  hits: number[];
}

export function rateLimit(opts: { windowMs: number; max: number; keyPrefix: string; message?: string }): RequestHandler {
  const buckets = new Map<string, RateBucket>();

  // Periodic map compaction to avoid unbounded growth
  const timer = setInterval(() => {
    const cutoff = Date.now() - opts.windowMs;
    for (const [k, b] of buckets.entries()) {
      b.hits = b.hits.filter((ts) => ts > cutoff);
      if (b.hits.length === 0) buckets.delete(k);
    }
  }, Math.max(opts.windowMs, 60_000));
  timer.unref();

  return (req, res, next) => {
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const ip = forwarded || req.ip || req.socket.remoteAddress || "unknown";
    const key = `${opts.keyPrefix}:${ip}`;
    const now = Date.now();
    const cutoff = now - opts.windowMs;
    const bucket = buckets.get(key) || { hits: [] };
    bucket.hits = bucket.hits.filter((ts) => ts > cutoff);

    if (bucket.hits.length >= opts.max) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.hits[0] + opts.windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        detail: opts.message || "Trop de requêtes effectuées. Veuillez patienter quelques instants.",
      });
    }

    bucket.hits.push(now);
    buckets.set(key, bucket);
    return next();
  };
}
