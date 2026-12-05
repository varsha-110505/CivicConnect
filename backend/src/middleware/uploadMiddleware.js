const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const uploadDirectory = path.resolve(
  __dirname,
  "../../uploads/issues"
);

fs.mkdirSync(uploadDirectory, { recursive: true });

const allowedTypes = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => {
    callback(null, uploadDirectory);
  },

  filename: (_req, file, callback) => {
    const extension = allowedTypes[file.mimetype];

    callback(
      null,
      `${crypto.randomUUID()}${extension}`
    );
  },
});

const upload = multer({
  storage,

  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 3,
  },

  fileFilter: (_req, file, callback) => {
    if (!allowedTypes[file.mimetype]) {
      return callback(
        new Error(
          "Only JPG, PNG, and WebP images are allowed."
        )
      );
    }

    callback(null, true);
  },
});

function uploadIssuePhotos(req, res, next) {
  upload.array("photos", 3)(req, res, (error) => {
    if (error) {
      if (error.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          success: false,
          message: "Each photo must be 5 MB or smaller.",
        });
      }

      if (error.code === "LIMIT_FILE_COUNT") {
        return res.status(400).json({
          success: false,
          message: "You can upload at most 3 photos.",
        });
      }

      return res.status(400).json({
        success: false,
        message: error.message || "Photo upload failed.",
      });
    }

    next();
  });
}

module.exports = {
  uploadIssuePhotos,
  uploadDirectory,
};