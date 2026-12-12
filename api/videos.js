
const crypto = require("crypto");

const CLOUD = process.env.CLOUDINARY_CLOUD_NAME;
const API_KEY = process.env.CLOUDINARY_API_KEY;
const API_SECRET = process.env.CLOUDINARY_API_SECRET;
const OWNER_PASSWORD = process.env.OWNER_PASSWORD;

const FOLDER = "kutroom";
const MANIFEST = "kutroom/videos.json";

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

function authorized(req) {
  const supplied = req.headers["x-admin-password"] || "";
  if (!OWNER_PASSWORD || !supplied) return false;

  const a = Buffer.from(supplied);
  const b = Buffer.from(OWNER_PASSWORD);

  return a.length === b.length &&
    crypto.timingSafeEqual(a, b);
}

async function readVideos() {
  const url =
    `https://res.cloudinary.com/${CLOUD}/raw/upload/${MANIFEST}?t=${Date.now()}`;

  const r = await fetch(url, { cache: "no-store" });

  // Changed: return null when the manifest does not exist.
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

  Object.entries(params).forEach(([k, v]) =>
    form.append(k, v)
  );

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

module.exports = async (req, res) => {
  try {
    if (!CLOUD || !API_KEY || !API_SECRET || !OWNER_PASSWORD) {
      return res.status(500).json({
        error: "Missing environment variables"
      });
    }

    if (req.method === "GET") {
      const videos = await readVideos();

      return res.status(200).json({
        cloud: CLOUD,
        videos
      });
    }

    if (req.method !== "POST") {
      return res.status(405).json({
        error: "Method not allowed"
      });
    }

    const action = req.query.action;

    if (action === "auth") {
      if (!authorized(req)) {
        return res.status(401).json({
          error: "Unauthorized"
        });
      }

      return res.status(200).json({
        success: true
      });
    }

    if (!authorized(req)) {
      return res.status(401).json({
        error: "Unauthorized"
      });
    }

    if (action === "sign") {
      const timestamp = Math.floor(Date.now() / 1000);

      const params = {
        folder: FOLDER,
        timestamp: String(timestamp)
      };

      return res.status(200).json({
        cloud: CLOUD,
        api_key: API_KEY,
        timestamp,
        signature: signature(params),
        folder: FOLDER
      });
    }

    if (action === "save") {
      const videos = req.body?.videos;

      if (!Array.isArray(videos)) {
        return res.status(400).json({
          error: "Invalid video list"
        });
      }

      await saveVideos(videos);

      return res.status(200).json({
        success: true
      });
    }

    if (action === "destroy") {
      const id = req.body?.id;

      if (!id || typeof id !== "string") {
        return res.status(400).json({
          error: "Missing video ID"
        });
      }

      const timestamp = Math.floor(Date.now() / 1000);

      const params = {
        public_id: id,
        timestamp: String(timestamp)
      };

      const form = new FormData();

      Object.entries(params).forEach(([k, v]) =>
        form.append(k, v)
      );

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

      return res.status(200).json({
        success: true
      });
    }

    return res.status(400).json({
      error: "Unknown action"
    });

  } catch (err) {
    console.error(err);

    return res.status(500).json({
      error: "Server error"
    });
  }
};
