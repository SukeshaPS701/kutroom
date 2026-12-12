
const crypto = require("crypto");

const CLOUD = process.env.CLOUDINARY_CLOUD_NAME;
const API_KEY = process.env.CLOUDINARY_API_KEY;
const API_SECRET = process.env.CLOUDINARY_API_SECRET;
const OWNER_PASSWORD = process.env.OWNER_PASSWORD;

const FOLDER = "kutroom";
const MANIFEST = "kutroom/videos.json";

function response(statusCode, data) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    body: JSON.stringify(data)
  };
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

function authorized(event) {
  const supplied = event.headers["x-admin-password"] || "";

  if (!OWNER_PASSWORD || !supplied) return false;

  const a = Buffer.from(supplied);
  const b = Buffer.from(OWNER_PASSWORD);

  return a.length === b.length &&
    crypto.timingSafeEqual(a, b);
}

function parseBody(event) {
  if (!event.body) return {};

  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;

  return JSON.parse(raw);
}

async function readVideos() {
  const url =
    `https://res.cloudinary.com/${CLOUD}/raw/upload/${MANIFEST}?t=${Date.now()}`;

  const r = await fetch(url, { cache: "no-store" });

  if (r.status === 404) return null;

  if (!r.ok) {
    throw new Error("Could not load video list");
  }

  const data = await r.json();
  return Array.isArray(data) ? data : null;
}

async function saveVideos(videos) {
  const timestamp = Math.floor(Date.now() / 1000);

  const params = {
    overwrite: "true",
    public_id: MANIFEST,
    timestamp: String(timestamp)
  };

  const form = new FormData();

  form.append(
    "file",
    new Blob([JSON.stringify(videos)], {
      type: "application/json"
    }),
    "videos.json"
  );

  Object.entries(params).forEach(([k, v]) => {
    form.append(k, v);
  });

  form.append("api_key", API_KEY);
  form.append("signature", signature(params));

  const r = await fetch(
    `https://api.cloudinary.com/v1_1/${CLOUD}/raw/upload`,
    {
      method: "POST",
      body: form
    }
  );

  if (!r.ok) {
    throw new Error("Could not save video list");
  }
}

exports.handler = async (event) => {
  try {
    if (!CLOUD || !API_KEY || !API_SECRET || !OWNER_PASSWORD) {
      return response(500, {
        error: "Missing environment variables"
      });
    }

    const method = event.httpMethod;
    const action =
      event.queryStringParameters?.action;

    if (method === "GET") {
      const videos = await readVideos();

      return response(200, {
        cloud: CLOUD,
        videos
      });
    }

    if (method !== "POST") {
      return response(405, {
        error: "Method not allowed"
      });
    }

    if (action === "auth") {
      if (!authorized(event)) {
        return response(401, {
          error: "Unauthorized"
        });
      }

      return response(200, {
        success: true
      });
    }

    if (!authorized(event)) {
      return response(401, {
        error: "Unauthorized"
      });
    }

    const body = parseBody(event);

    if (action === "sign") {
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

    if (action === "save") {
      const videos = body.videos;

      if (!Array.isArray(videos)) {
        return response(400, {
          error: "Invalid video list"
        });
      }

      await saveVideos(videos);

      return response(200, {
        success: true
      });
    }

    if (action === "destroy") {
      const id = body.id;

      if (!id || typeof id !== "string") {
        return response(400, {
          error: "Missing video ID"
        });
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

      const r = await fetch(
        `https://api.cloudinary.com/v1_1/${CLOUD}/video/destroy`,
        {
          method: "POST",
          body: form
        }
      );

      if (!r.ok) {
        throw new Error("Cloudinary delete failed");
      }

      return response(200, {
        success: true
      });
    }

    return response(400, {
      error: "Unknown action"
    });

  } catch (err) {
    console.error("Netlify video function error:", err);

    return response(500, {
      error: "Server error"
    });
  }
};
