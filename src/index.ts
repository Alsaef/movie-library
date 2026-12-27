export interface Env {
  ASSETS: Fetcher;
  MOVIES: R2Bucket;
  DB: D1Database;
  SITE_NAME?: string;
  ADMIN_PASSWORD?: string;
  "admin-password"?: string;
  SESSION_SECRET: string;
}

const COOKIE = "ml_admin";
const SESSION_DAYS = 7;
const VIDEO_TYPES = new Set([
  "video/mp4", "video/webm", "video/quicktime", "video/x-matroska",
  "video/x-msvideo", "video/ogg", "video/mpeg",
]);
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

type MovieRow = {
  id: string; title: string; description: string; year: number | null;
  genre: string; poster_key: string | null; poster_url: string | null;
  source_type: "r2" | "drive"; drive_file_id: string | null;
  r2_key: string | null; file_name: string; content_type: string; size: number;
  views: number; created_at: string;
};

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}
const err = (message: string, status = 400) => json({ error: message }, status);

function publicMovie(m: MovieRow) {
  const isDrive = m.source_type === "drive" && !!m.drive_file_id;
  return {
    id: m.id, title: m.title, description: m.description, year: m.year,
    genre: m.genre, size: m.size, views: m.views, createdAt: m.created_at,
    fileName: m.file_name, contentType: m.content_type,
    source: isDrive ? "drive" : "r2",
    poster: m.poster_url || (m.poster_key ? `/poster/${encodeURIComponent(m.poster_key)}` : null),
    streamUrl: isDrive ? null : `/stream/${m.id}`,
    // Drive movies play in Google's own player; file must be shared
    // "Anyone with the link" or viewers will see a request-access screen.
    embedUrl: isDrive ? `https://drive.google.com/file/d/${m.drive_file_id}/preview` : null,
  };
}

/**
 * Extract a Google Drive file ID from a share link (or a bare ID).
 * Accepts: /file/d/ID/view, open?id=ID, uc?id=ID, docs.google.com/file/d/ID.
 * Folder links are rejected (a folder cannot be played as one movie).
 */
export function extractDriveFileId(input: string): string | null {
  const value = (input || "").trim();
  if (!value) return null;
  if (/^[A-Za-z0-9_-]{10,}$/.test(value)) return value; // bare file ID
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (!/(^|\.)google\.com$/.test(url.hostname)) return null;
  if (/\/drive\/folders\//.test(url.pathname)) return null;
  const pathMatch = url.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/);
  if (pathMatch) return pathMatch[1];
  const idParam = url.searchParams.get("id");
  if (idParam && /^[A-Za-z0-9_-]{10,}$/.test(idParam)) return idParam;
  return null;
}

// ---------- auth ----------
const enc = new TextEncoder();
function b64url(bytes: ArrayBuffer | Uint8Array) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = ""; for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function sha256(text: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}
async function timingSafeEqual(a: string, b: string) {
  const [ha, hb] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0; for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}
async function sign(env: Env, payload: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(env.SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
}
async function makeSession(env: Env) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const payload = `admin.${exp}`;
  return `${payload}.${await sign(env, payload)}`;
}
async function isAdmin(req: Request, env: Env) {
  if (!env.SESSION_SECRET) return false;
  const cookie = req.headers.get("cookie") || "";
  const value = cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!value) return false;
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "admin") return false;
  if (Number(parts[1]) < Math.floor(Date.now() / 1000)) return false;
  return timingSafeEqual(parts[2], await sign(env, `${parts[0]}.${parts[1]}`));
}
function sessionCookie(value: string, maxAge: number) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

// ---------- helpers ----------
function safeExt(name: string) {
  const m = name.toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  return m ? m[1] : "bin";
}
function cleanText(v: unknown, max: number) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function cleanYear(v: unknown) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1900 && n <= 2100 ? n : null;
}
async function getMovie(env: Env, id: string) {
  return env.DB.prepare("SELECT * FROM movies WHERE id = ?").bind(id).first<MovieRow>();
}

/** Parse a single HTTP byte range. Returns null = no/invalid range. */
export function parseRange(header: string | null, size: number) {
  if (!header) return null;
  const m = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number, end: number;
  if (m[1] === "") { // suffix range: last N bytes
    const n = Number(m[2]); if (!n) return null;
    start = Math.max(0, size - n); end = size - 1;
  } else {
    start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return "unsatisfiable" as const;
  return { start, end };
}

async function streamMovie(req: Request, env: Env, id: string) {
  const movie = await getMovie(env, id);
  if (!movie) return err("Movie not found", 404);
  if (movie.source_type === "drive" || !movie.r2_key) {
    return err("This movie plays from Google Drive, not from R2 streaming", 404);
  }
  const head = await env.MOVIES.head(movie.r2_key);
  if (!head) return err("Movie file missing from storage", 404);
  const size = head.size;
  const range = parseRange(req.headers.get("range"), size);
  if (range === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  }
  const headers = new Headers({
    "content-type": movie.content_type,
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=3600",
    "content-disposition": `inline; filename="${movie.file_name.replace(/"/g, "")}"`,
  });
  if (req.method === "HEAD") {
    headers.set("content-length", String(size));
    return new Response(null, { headers });
  }
  if (!range) {
    // Count a view only on a fresh full/start request, not every seek chunk.
    env.DB.prepare("UPDATE movies SET views = views + 1 WHERE id = ?").bind(id).run().catch(() => {});
    const obj = await env.MOVIES.get(movie.r2_key);
    if (!obj) return err("Movie file missing from storage", 404);
    headers.set("content-length", String(size));
    return new Response(obj.body, { headers });
  }
  if (range.start === 0) {
    env.DB.prepare("UPDATE movies SET views = views + 1 WHERE id = ?").bind(id).run().catch(() => {});
  }
  const obj = await env.MOVIES.get(movie.r2_key, {
    range: { offset: range.start, length: range.end - range.start + 1 },
  });
  if (!obj) return err("Movie file missing from storage", 404);
  headers.set("content-range", `bytes ${range.start}-${range.end}/${size}`);
  headers.set("content-length", String(range.end - range.start + 1));
  return new Response(obj.body, { status: 206, headers });
}

// Edge-cache the public movie list briefly so repeat opens are instant.
// Admin mutations purge it (same colo); ?fresh=1 (admin page) bypasses it.
const MOVIES_CACHE_KEY = "https://movie-library.internal/api/movies";
async function purgeMoviesCache() {
  try { await caches.default.delete(MOVIES_CACHE_KEY); } catch { /* cache unavailable */ }
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      // ----- public API -----
      if (path === "/api/health") return json({ ok: true, site: env.SITE_NAME || "Movie Library" });

      if (path === "/api/movies" && req.method === "GET") {
        const q = (url.searchParams.get("q") || "").trim();
        const useCache = !q && !url.searchParams.has("fresh");
        if (useCache) {
          try {
            const hit = await caches.default.match(MOVIES_CACHE_KEY);
            if (hit) return hit;
          } catch { /* fall through to DB */ }
        }
        const rows = q
          ? await env.DB.prepare(
              "SELECT * FROM movies WHERE title LIKE ? OR genre LIKE ? ORDER BY created_at DESC LIMIT 200")
              .bind(`%${q}%`, `%${q}%`).all<MovieRow>()
          : await env.DB.prepare("SELECT * FROM movies ORDER BY created_at DESC LIMIT 200").all<MovieRow>();
        const res = json({ movies: rows.results.map(publicMovie) }, 200,
          useCache ? { "cache-control": "public, max-age=10, s-maxage=60, stale-while-revalidate=120" } : {});
        if (useCache) {
          try { ctx.waitUntil(caches.default.put(MOVIES_CACHE_KEY, res.clone())); } catch { /* ignore */ }
        }
        return res;
      }

      const movieMatch = path.match(/^\/api\/movies\/([a-zA-Z0-9-]+)$/);
      if (movieMatch && req.method === "GET") {
        const m = await getMovie(env, movieMatch[1]);
        return m ? json({ movie: publicMovie(m) }) : err("Movie not found", 404);
      }

      const viewMatch = path.match(/^\/api\/movies\/([a-zA-Z0-9-]+)\/view$/);
      if (viewMatch && req.method === "POST") {
        const m = await getMovie(env, viewMatch[1]);
        if (!m) return err("Movie not found", 404);
        // R2 movies count views on /stream; Drive movies count here,
        // called once when the watch page opens.
        if (m.source_type === "drive") {
          await env.DB.prepare("UPDATE movies SET views = views + 1 WHERE id = ?")
            .bind(m.id).run().catch(() => {});
        }
        return json({ ok: true });
      }

      const streamMatch = path.match(/^\/stream\/([a-zA-Z0-9-]+)$/);
      if (streamMatch && (req.method === "GET" || req.method === "HEAD")) {
        return streamMovie(req, env, streamMatch[1]);
      }

      if (path.startsWith("/poster/") && req.method === "GET") {
        const key = decodeURIComponent(path.slice("/poster/".length));
        if (!key.startsWith("posters/")) return err("Not found", 404);
        const obj = await env.MOVIES.get(key);
        if (!obj) return err("Not found", 404);
        return new Response(obj.body, {
          headers: {
            "content-type": obj.httpMetadata?.contentType || "image/jpeg",
            "cache-control": "public, max-age=604800, immutable",
          },
        });
      }

      // ----- admin auth -----
      if (path === "/api/admin/login" && req.method === "POST") {
        const adminPassword = env.ADMIN_PASSWORD || env["admin-password"];
        if (!adminPassword || !env.SESSION_SECRET) return err("Admin secrets are not configured", 500);
        const body = await req.json().catch(() => ({})) as { password?: string };
        const ok = typeof body.password === "string" && await timingSafeEqual(body.password, adminPassword);
        if (!ok) {
          await new Promise((r) => setTimeout(r, 600)); // slow down guessing
          return err("Wrong password", 401);
        }
        return json({ ok: true }, 200, { "set-cookie": sessionCookie(await makeSession(env), SESSION_DAYS * 86400) });
      }
      if (path === "/api/admin/logout" && req.method === "POST") {
        return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
      }

      if (path.startsWith("/api/admin/")) {
        if (!(await isAdmin(req, env))) return err("Login required", 401);

        if (path === "/api/admin/me") return json({ ok: true });

        if (path === "/api/admin/stats" && req.method === "GET") {
          const row = await env.DB.prepare(
            `SELECT COUNT(*) AS count,
               SUM(CASE WHEN source_type='drive' THEN 1 ELSE 0 END) AS driveCount,
               COALESCE(SUM(CASE WHEN source_type='r2' THEN size ELSE 0 END),0) AS bytes,
               COALESCE(SUM(views),0) AS views FROM movies`)
            .first<{ count: number; driveCount: number; bytes: number; views: number }>();
          return json({ stats: row, freeBytes: 10 * 1024 * 1024 * 1024 });
        }

        // Optional poster image (small, direct upload)
        if (path === "/api/admin/poster" && req.method === "POST") {
          const form = await req.formData().catch(() => null);
          const file = form?.get("poster") as File | null;
          if (!file || typeof file === "string") return err("poster file is required");
          if (!IMAGE_TYPES.has(file.type)) return err("Poster must be JPG, PNG, WebP or GIF");
          if (file.size > 5 * 1024 * 1024) return err("Poster must be under 5 MB");
          const key = `posters/${crypto.randomUUID()}.${safeExt(file.name)}`;
          await env.MOVIES.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
          return json({ posterKey: key, poster: `/poster/${encodeURIComponent(key)}` });
        }

        // Add a movie by Google Drive share link (no file upload; plays
        // via Drive preview embed). File must be shared "Anyone with the link".
        if (path === "/api/admin/movies/drive" && req.method === "POST") {
          const b = await req.json().catch(() => ({})) as Record<string, unknown>;
          const title = cleanText(b.title, 200);
          const driveUrl = cleanText(b.driveUrl, 1000);
          if (!title) return err("Title is required");
          if (!driveUrl) return err("Google Drive link is required");
          if (/\/drive\/folders\//.test(driveUrl)) {
            return err("That is a Drive folder link. Open the movie file in Drive and copy its share link instead.");
          }
          const driveFileId = extractDriveFileId(driveUrl);
          if (!driveFileId) {
            return err("Could not find a Drive file ID in that link. Use a share link like https://drive.google.com/file/d/.../view?usp=sharing");
          }
          const posterUrl = cleanText(b.posterUrl, 1000);
          if (posterUrl && !/^https:\/\//.test(posterUrl)) return err("Poster URL must start with https://");
          const existing = await env.DB.prepare(
            "SELECT id, title FROM movies WHERE drive_file_id = ?")
            .bind(driveFileId).first<{ id: string; title: string }>();
          if (existing) return err(`This Drive movie is already in the library as "${existing.title}"`, 409);
          const id = crypto.randomUUID();
          await env.DB.prepare(
            `INSERT INTO movies (id, title, description, year, genre, poster_key, poster_url,
               source_type, drive_file_id, r2_key, file_name, content_type, size)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'drive', ?, NULL, '', '', 0)`)
            .bind(id, title, cleanText(b.description, 2000), cleanYear(b.year),
              cleanText(b.genre, 100), cleanText(b.posterKey, 300) || null,
              posterUrl || null, driveFileId).run();
          const movie = await getMovie(env, id);
          ctx.waitUntil(purgeMoviesCache());
          return json({ ok: true, movie: movie ? publicMovie(movie) : null });
        }

        // Start a multipart upload (large movies, chunked from the browser)
        if (path === "/api/admin/uploads" && req.method === "POST") {
          const b = await req.json().catch(() => ({})) as Record<string, unknown>;
          const title = cleanText(b.title, 200);
          const fileName = cleanText(b.fileName, 300);
          const contentType = cleanText(b.contentType, 100);
          const size = Number(b.size);
          if (!title || !fileName) return err("Title and file are required");
          if (!VIDEO_TYPES.has(contentType)) return err("Only video files are allowed (MP4/WebM/MOV/MKV)");
          if (!Number.isFinite(size) || size <= 0) return err("Invalid file size");
          const id = crypto.randomUUID();
          const r2Key = `movies/${id}.${safeExt(fileName)}`;
          const posterUrl = cleanText(b.posterUrl, 1000);
          if (posterUrl && !/^https:\/\//.test(posterUrl)) return err("Poster URL must start with https://");
          const upload = await env.MOVIES.createMultipartUpload(r2Key, {
            httpMetadata: { contentType },
          });
          await env.DB.prepare(
            `INSERT INTO uploads (id, r2_upload_id, r2_key, title, description, year, genre,
               poster_key, poster_url, file_name, content_type, size)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(id, upload.uploadId, r2Key, title, cleanText(b.description, 2000),
              cleanYear(b.year), cleanText(b.genre, 100),
              cleanText(b.posterKey, 300) || null, posterUrl || null,
              fileName, contentType, size).run();
          return json({ uploadId: id, movieId: id });
        }

        const partMatch = path.match(/^\/api\/admin\/uploads\/([a-zA-Z0-9-]+)\/parts\/(\d+)$/);
        if (partMatch && req.method === "PUT") {
          const up = await env.DB.prepare("SELECT * FROM uploads WHERE id = ?")
            .bind(partMatch[1]).first<{ r2_key: string; r2_upload_id: string }>();
          if (!up) return err("Upload not found", 404);
          const partNumber = Number(partMatch[2]);
          if (partNumber < 1 || partNumber > 10000) return err("Invalid part number");
          if (!req.body) return err("Empty chunk");
          const part = await env.MOVIES.resumeMultipartUpload(up.r2_key, up.r2_upload_id)
            .uploadPart(partNumber, req.body);
          return json({ partNumber: part.partNumber, etag: part.etag });
        }

        const completeMatch = path.match(/^\/api\/admin\/uploads\/([a-zA-Z0-9-]+)\/complete$/);
        if (completeMatch && req.method === "POST") {
          const up = await env.DB.prepare("SELECT * FROM uploads WHERE id = ?")
            .bind(completeMatch[1]).first<any>();
          if (!up) return err("Upload not found", 404);
          const b = await req.json().catch(() => ({})) as { parts?: { partNumber: number; etag: string }[] };
          if (!Array.isArray(b.parts) || b.parts.length === 0) return err("parts are required");
          const parts = [...b.parts].sort((a, c) => a.partNumber - c.partNumber);
          await env.MOVIES.resumeMultipartUpload(up.r2_key, up.r2_upload_id).complete(parts);
          const head = await env.MOVIES.head(up.r2_key);
          await env.DB.batch([
            env.DB.prepare(
              `INSERT INTO movies (id, title, description, year, genre, poster_key, poster_url,
                 source_type, r2_key, file_name, content_type, size)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'r2', ?, ?, ?, ?)`)
              .bind(up.id, up.title, up.description, up.year, up.genre, up.poster_key,
                up.poster_url, up.r2_key, up.file_name, up.content_type, head?.size ?? up.size),
            env.DB.prepare("DELETE FROM uploads WHERE id = ?").bind(up.id),
          ]);
          const movie = await getMovie(env, up.id);
          ctx.waitUntil(purgeMoviesCache());
          return json({ ok: true, movie: movie ? publicMovie(movie) : null });
        }

        const abortMatch = path.match(/^\/api\/admin\/uploads\/([a-zA-Z0-9-]+)$/);
        if (abortMatch && req.method === "DELETE") {
          const up = await env.DB.prepare("SELECT * FROM uploads WHERE id = ?")
            .bind(abortMatch[1]).first<{ r2_key: string; r2_upload_id: string; poster_key: string | null }>();
          if (up) {
            await env.MOVIES.resumeMultipartUpload(up.r2_key, up.r2_upload_id).abort().catch(() => {});
            if (up.poster_key) await env.MOVIES.delete(up.poster_key).catch(() => {});
            await env.DB.prepare("DELETE FROM uploads WHERE id = ?").bind(abortMatch[1]).run();
          }
          return json({ ok: true });
        }

        // Edit / delete a movie
        const adminMovieMatch = path.match(/^\/api\/admin\/movies\/([a-zA-Z0-9-]+)$/);
        if (adminMovieMatch && req.method === "PATCH") {
          const b = await req.json().catch(() => ({})) as Record<string, unknown>;
          const title = cleanText(b.title, 200);
          if (!title) return err("Title is required");
          const current = await getMovie(env, adminMovieMatch[1]);
          if (!current) return err("Movie not found", 404);
          let driveFileId = current.drive_file_id;
          const driveUrl = cleanText(b.driveUrl, 1000);
          if (driveUrl) {
            if (current.source_type !== "drive") return err("Drive link can only be changed on a Drive movie");
            driveFileId = extractDriveFileId(driveUrl);
            if (!driveFileId) return err("Could not find a Drive file ID in that link");
          }
          await env.DB.prepare(
            "UPDATE movies SET title=?, description=?, year=?, genre=?, drive_file_id=? WHERE id=?")
            .bind(title, cleanText(b.description, 2000), cleanYear(b.year),
              cleanText(b.genre, 100), driveFileId, adminMovieMatch[1]).run();
          const m = await getMovie(env, adminMovieMatch[1]);
          ctx.waitUntil(purgeMoviesCache());
          return m ? json({ movie: publicMovie(m) }) : err("Movie not found", 404);
        }
        if (adminMovieMatch && req.method === "DELETE") {
          const m = await getMovie(env, adminMovieMatch[1]);
          if (!m) return err("Movie not found", 404);
          if (m.r2_key) await env.MOVIES.delete(m.r2_key); // Drive file itself is untouched
          if (m.poster_key) await env.MOVIES.delete(m.poster_key).catch(() => {});
          await env.DB.prepare("DELETE FROM movies WHERE id = ?").bind(m.id).run();
          ctx.waitUntil(purgeMoviesCache());
          return json({ ok: true });
        }

        return err("Not found", 404);
      }

      if (path.startsWith("/api/")) return err("Not found", 404);

      if (path === "/admin" || path.startsWith("/admin/")) return err("Not found", 404);

      // Static frontend (SPA); secret admin entry is /ratul-superior (handled in app.js)
      const assetRes = await env.ASSETS.fetch(req);
      const headers = new Headers(assetRes.headers);
      if (path === "/app.js" || path === "/style.css") {
        // Versioned URLs (?v=) can be cached forever; index.html bumps the
        // version whenever these files change.
        headers.set("cache-control", url.searchParams.has("v")
          ? "public, max-age=31536000, immutable"
          : "public, max-age=86400, stale-while-revalidate=604800");
      } else {
        // HTML shell: short cache + stale-while-revalidate so repeat opens
        // are instant; a new deploy shows up within about a minute.
        // (Cloudflare strips the HTML ETag, so 304 revalidation alone
        // would still cost a round trip on every open.)
        headers.set("cache-control", "public, max-age=60, stale-while-revalidate=86400");
      }
      return new Response(assetRes.body, { status: assetRes.status, headers });
    } catch (e) {
      console.error(e);
      return err(e instanceof Error ? e.message : "Server error", 500);
    }
  },
};
