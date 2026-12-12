
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/netlify-db";
import { videos } from "../../db/schema.ts";

const CLOUD = process.env.CLOUDINARY_CLOUD_NAME;
const API_KEY = process.env.CLOUDINARY_API_KEY;
const API_SECRET = process.env.CLOUDINARY_API_SECRET;
const OWNER_PASSWORD = process.env.OWNER_PASSWORD;

const FOLDER = "kutroom";
const MANIFEST = "kutroom/videos.json";

function response(statusCode, data) {
  return Response.json(data, { status: statusCode, headers: { "Cache-Control": "no-store" } });
}

function signature(params) {
  const str = Object.keys(params)
    .sort()
    .map(k => `${k}=${params[k]}`)
    .join("&");

  return crypto
    .createHash("sha1")
    .update(str + API_SECRET)
    .digest("hex");
}

function authorized(request) {
  const supplied = request.headers.get("x-admin-password") || "";

  if (!OWNER_PASSWORD || !supplied) return false;

  const a = Buffer.from(supplied);
  const b = Buffer.from(OWNER_PASSWORD);

  return a.length === b.length &&
    crypto.timingSafeEqual(a, b);
}

async function readVideos() {
  if (!CLOUD) return null;
  const url =
    `https://res.cloudinary.com/${CLOUD}/raw/upload/${MANIFEST}?t=${Date.now()}`;

  const r = await fetch(url, { signal: AbortSignal.timeout(3000) });

  if (r.status === 404) return null;

  if (!r.ok) {
    throw new Error("Could not load video list");
  }

  const data = await r.json();
  return Array.isArray(data) ? data : null;
}

function validId(id) {
  return typeof id === "string" && id.length <= 255 &&
    /^[\w-]+(?:\/[\w-]+)*$/.test(id);
}

function validUpload({ id, version, proof }) {
  if (!API_SECRET || !Number.isSafeInteger(version) || version <= 0 ||
      typeof proof !== "string" || !/^[a-f\d]{40}$/i.test(proof)) return false;

  return crypto.timingSafeEqual(
    Buffer.from(proof, "hex"),
    Buffer.from(signature({ public_id: id, version }), "hex")
  );
}

export default async (request, context) => {
  try {
    const { method, url } = request;
    const action = new URL(url).searchParams.get("action");

    if (method === "GET") {
      const [stored, legacy] = await Promise.all([
        drizzle().select().from(videos),
        readVideos().catch(() => null)
      ]);
      return response(200, {
        cloud: CLOUD,
        videos: legacy,
        stored
      });
    }

    if (method !== "POST") {
      return response(405, {
        error: "Method not allowed"
      });
    }

    if (!authorized(request)) {
      return response(401, {
        error: "Unauthorized"
      });
    }

    if (action === "auth") return response(200, { success: true });

    if (action === "sign") {
      if (!CLOUD || !API_KEY || !API_SECRET) {
        return response(503, { error: "Video upload is not configured" });
      }
      const timestamp = Math.floor(Date.now() / 1000);

      const params = {
        folder: FOLDER,
        timestamp: String(timestamp)
      };

      return response(200, {
        cloud: CLOUD,
        api_key: API_KEY,
        timestamp,
        signature: signature(params),
        folder: FOLDER
      });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return response(400, { error: "Invalid request" });
    const { id } = body;
    if (!validId(id)) return response(400, { error: "Invalid video ID" });
    const title = typeof body.title === "string" ? body.title.trim() : "";

    if (action === "add") {
      if (!title || title.length > 255 || !validUpload(body)) {
        return response(400, { error: "Invalid video upload" });
      }
      const db = drizzle();
      const [inserted] = await db.insert(videos).values({ id, title, t: Date.now() })
        .onConflictDoNothing().returning();
      if (inserted) return response(201, { video: inserted });

      const [existing] = await db.select().from(videos).where(eq(videos.id, id));
      if (!existing || existing.removed) {
        return response(409, { error: "Video was removed" });
      }
      return response(200, { video: existing });
    }

    if (action === "rename") {
      if (!title || title.length > 255 || !Number.isSafeInteger(body.t) || body.t < 0) {
        return response(400, { error: "Invalid video title or order" });
      }
      await drizzle().insert(videos).values({ id, title, t: body.t })
        .onConflictDoUpdate({ target: videos.id, set: { title } });
      return response(200, { success: true });
    }

    if (action === "remove") {
      await drizzle().insert(videos).values({ id, title: "", t: 0, removed: true })
        .onConflictDoUpdate({ target: videos.id, set: { removed: true } });

      if (!body.deleteAsset || !context.deploy.published || !CLOUD || !API_KEY || !API_SECRET) {
        return response(200, { success: true });
      }

      const timestamp = Math.floor(Date.now() / 1000);

      const params = {
        public_id: id,
        timestamp: String(timestamp)
      };

      const form = new FormData();

      Object.entries(params).forEach(([k, v]) => {
        form.append(k, v);
      });

      form.append("api_key", API_KEY);
      form.append("signature", signature(params));

      await fetch(
        `https://api.cloudinary.com/v1_1/${CLOUD}/video/destroy`,
        {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(3000)
        }
      ).catch(() => {});

      return response(200, {
        success: true
      });
    }

    return response(400, {
      error: "Unknown action"
    });

  } catch {
    console.error("Netlify video function could not complete the request.");

    return response(500, {
      error: "Server error"
    });
  }
};
