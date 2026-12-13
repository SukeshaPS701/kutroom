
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

// Read a manifest from a specific Cloudinary URL.
async function readManifestUrl(url) {
  const r = await fetch(url, {
    cache: "no-store",
    headers: {
      "Cache-Control": "no-cache",
      "Pragma": "no-cache"
    }
  });

  if (!r.ok) {
    throw new Error(
      `Could not read Cloudinary manifest: HTTP ${r.status}`
    );
  }

  const data = await r.json();

  if (!Array.isArray(data)) {
    throw new Error("Invalid video manifest received from Cloudinary");
  }

  return data;
}

// Read the current public gallery manifest.
async function readVideos() {
  const url =
    `https://res.cloudinary.com/${CLOUD}/raw/upload/${MANIFEST}?t=${Date.now()}`;

  const r = await fetch(url, {
    cache: "no-store",
    headers: {
      "Cache-Control": "no-cache",
      "Pragma": "no-cache"
    }
  });

  if (r.status === 404) return null;

  if (!r.ok) {
    throw new Error(
      `Could not load video list from Cloudinary: HTTP ${r.status}`
    );
  }

  const data = await r.json();

  if (!Array.isArray(data)) {
    throw new Error("Invalid video manifest received from Cloudinary");
  }

  return data;
}

// Verify saved videos by ID and title.
function verifyVideos(expected, saved) {
  if (!Array.isArray(saved)) {
    throw new Error("Manifest verification failed: invalid video list");
  }

  const savedMap = new Map(
    saved.map(video => [String(video.id), video])
  );

  const missingVideos = expected.filter(video => {
    const actual = savedMap.get(String(video.id));

    return !actual ||
      String(actual.title) !== String(video.title);
  });

  if (
    missingVideos.length > 0 ||
    saved.length !== expected.length
  ) {
    console.error("Manifest verification mismatch:", {
      expectedCount: expected.length,
      savedCount: saved.length,
      missingVideos: missingVideos.map(video => ({
        id: video.id,
        title: video.title
      }))
    });

    throw new Error(
      `Manifest verification failed: expected ${expected.length} videos, found ${saved.length}`
    );
  }

  return true;
}

// Save and verify the permanent manifest.
async function saveVideos(videos) {
  const timestamp = Math.floor(Date.now() / 1000);

  const params = {
    overwrite: "true",
    invalidate: "true",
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

  const result = await r.json();

  if (!r.ok || result.error) {
    console.error("Manifest save failed:", result);

    throw new Error(
      result.error?.message ||
      "Cloudinary manifest upload failed"
    );
  }

  console.log("Cloudinary manifest upload:", {
    public_id: result.public_id,
    version: result.version,
    bytes: result.bytes,
    secure_url: result.secure_url
  });

  if (!result.version || !result.public_id) {
    throw new Error(
      "Cloudinary did not return the manifest version or public ID"
    );
  }

  // Use Cloudinary's versioned URL to avoid reading an old cached copy.
  const versionedUrl = result.secure_url ||
    `https://res.cloudinary.com/${CLOUD}/raw/upload/v${result.version}/${result.public_id}`;

  const savedVideos = await readManifestUrl(versionedUrl);

  // Verify that the exact uploaded version contains all expected videos.
  verifyVideos(videos, savedVideos);

  console.log(
    `Manifest verified successfully: ${savedVideos.length} videos`
  );

  return result;
}

// Delete a video asset from Cloudinary.
async function destroyVideo(id) {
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

  const result = await r.json();

  if (!r.ok || result.error) {
    console.error("Cloudinary video deletion failed:", result);
    return false;
  }

  return result.result === "ok" ||
    result.result === "not found";
}

module.exports = async (req, res) => {
  try {
    if (!CLOUD || !API_KEY || !API_SECRET || !OWNER_PASSWORD) {
      return res.status(500).json({
        error: "Missing environment variables"
      });
    }

    // Public gallery.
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

    // Owner authentication.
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

    // Generate Cloudinary upload signature.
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

    // Add a newly uploaded video.
    if (action === "add") {
      const uploaded = req.body;

      if (
        !uploaded ||
        typeof uploaded.id !== "string" ||
        !uploaded.id.trim()
      ) {
        return res.status(400).json({
          error: "Invalid video ID"
        });
      }

      const videos = (await readVideos()) || [];

      const existing = videos.find(
        v => v.id === uploaded.id
      );

      const video = {
        ...(existing || {}),
        id: uploaded.id,
        title: String(
          uploaded.title || "Untitled video"
        ).trim().slice(0, 255),
        t: existing?.t || Math.floor(Date.now() / 1000),
        ...(uploaded.version
          ? { version: uploaded.version }
          : {}),
        ...(uploaded.proof
          ? { proof: uploaded.proof }
          : {})
      };

      const updated = videos.filter(
        v => v.id !== video.id
      );

      updated.push(video);

      await saveVideos(updated);

      return res.status(200).json({
        success: true,
        video
      });
    }

    // Rename an existing video.
    if (action === "rename") {
      const { id, title, t } = req.body || {};

      if (
        typeof id !== "string" ||
        typeof title !== "string" ||
        !title.trim()
      ) {
        return res.status(400).json({
          error: "Invalid video details"
        });
      }

      const videos = (await readVideos()) || [];

      const index = videos.findIndex(
        v => v.id === id
      );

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

    // Remove a video from the gallery.
    if (action === "remove") {
      const { id, deleteAsset } = req.body || {};

      if (typeof id !== "string" || !id.trim()) {
        return res.status(400).json({
          error: "Missing video ID"
        });
      }

      const videos = (await readVideos()) || [];

      const updated = videos.filter(
        v => v.id !== id
      );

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

    // Save a complete video list.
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

    // Delete an asset from Cloudinary.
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
