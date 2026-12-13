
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
    const details = await r.text();
    console.error("Manifest save failed:", details);
    throw new Error("Could not save video list to Cloudinary");
  }
}

async function destroyVideo(id) {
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
    console.error("Cloudinary video deletion failed:", await r.text());
    return false;
  }

  return true;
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

      res.setHeader("Cache-Control", "no-store");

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

    // Generate Cloudinary upload signature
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

    // Add newly uploaded video to the shared gallery
    if (action === "add") {
      const uploaded = req.body;

      if (!uploaded || typeof uploaded.id !== "string" || !uploaded.id.trim()) {
        return res.status(400).json({
          error: "Invalid video ID"
        });
      }

      const videos = (await readVideos()) || [];

      const existing = videos.find(v => v.id === uploaded.id);

      const video = {
        ...(existing || {}),
        id: uploaded.id,
        title: String(uploaded.title || "Untitled video").trim().slice(0, 255),
        t: existing?.t || Math.floor(Date.now() / 1000),
        ...(uploaded.version ? { version: uploaded.version } : {}),
        ...(uploaded.proof ? { proof: uploaded.proof } : {})
      };

      const updated = videos.filter(v => v.id !== video.id);
      updated.push(video);

      await saveVideos(updated);

      return res.status(200).json({
        success: true,
        video
      });
    }

    // Rename an existing video
    if (action === "rename") {
      const { id, title, t } = req.body || {};

      if (typeof id !== "string" || typeof title !== "string" || !title.trim()) {
        return res.status(400).json({
          error: "Invalid video details"
        });
      }

      const videos = (await readVideos()) || [];
      const index = videos.findIndex(v => v.id === id);

      if (index === -1) {
        return res.status(404).json({
          error: "Video not found"
        });
      }

      videos[index] = {
        ...videos[index],
        title: title.trim().slice(0, 255),
        ...(t !== undefined ? { t } : {})
      };

      await saveVideos(videos);

      return res.status(200).json({
        success: true
      });
    }

    // Remove a video from the shared gallery
    if (action === "remove") {
      const { id, deleteAsset } = req.body || {};

      if (typeof id !== "string" || !id.trim()) {
        return res.status(400).json({
          error: "Missing video ID"
        });
      }

      const videos = (await readVideos()) || [];
      const updated = videos.filter(v => v.id !== id);

      await saveVideos(updated);

      let assetDeleted = false;

      if (deleteAsset === true) {
        assetDeleted = await destroyVideo(id);
      }

      return res.status(200).json({
        success: true,
        assetDeleted
      });
    }

    // Keep support for the existing full-list save action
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

    // Keep support for the existing destroy action
    if (action === "destroy") {
      const id = req.body?.id;

      if (!id || typeof id !== "string") {
        return res.status(400).json({
          error: "Missing video ID"
        });
      }

      const deleted = await destroyVideo(id);

      if (!deleted) {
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
    console.error("Videos API error:", err);

    return res.status(500).json({
      error: err.message || "Server error"
    });
  }
};
