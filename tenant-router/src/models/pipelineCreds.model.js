const mongoose = require("mongoose");
const crypto = require("crypto");

const ALGO = "aes-256-cbc";

function normalizeKey(key) {
  const k = key || process.env.PASSWORD_AES_KEY;
  if (!k)
    throw new Error(
      "PASSWORD_AES_KEY env var is required for password encryption/decryption",
    );
  let buf = Buffer.from(k);
  if (buf.length < 32) {
    const padded = Buffer.alloc(32);
    buf.copy(padded);
    buf = padded;
  } else if (buf.length > 32) {
    buf = buf.slice(0, 32);
  }
  return buf;
}

function encryptText(plain, key) {
  const k = normalizeKey(key);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ALGO, k, iv);
  let encrypted = cipher.update(plain.toString(), "utf8", "base64");
  encrypted += cipher.final("base64");
  return iv.toString("base64") + ":" + encrypted;
}

function decryptText(encrypted, key) {
  if (!encrypted || !encrypted.toString().includes(":")) return encrypted;
  try {
    const k = normalizeKey(key);
    const [ivBase64, cipherBase64] = encrypted.split(":");
    const iv = Buffer.from(ivBase64, "base64");
    const decipher = crypto.createDecipheriv(ALGO, k, iv);
    let decrypted = decipher.update(cipherBase64, "base64", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
  } catch (_err) {
    return encrypted;
  }
}

// Onboarding sends the existing Base64 IV + ciphertext format from deployment-service.
function isEncryptedAppCredential(value) {
  if (!value || !process.env.PASSWORD_AES_KEY) return false;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length < 32 || bytes.length % 16 || bytes.toString("base64") !== value) {
    return false;
  }
  try {
    const key = crypto.createHash("sha256").update(process.env.PASSWORD_AES_KEY).digest();
    const decipher = crypto.createDecipheriv(ALGO, key, bytes.subarray(0, 16));
    decipher.update(bytes.subarray(16));
    decipher.final();
    return true;
  } catch {
    return false;
  }
}

const pipelineCredsSchema = new mongoose.Schema(
  {
    brand_id: {
      type: Number,
      required: true,
      unique: true,
    },
    brand_name: {
      type: String,
      required: true,
    },
    db_host: {
      type: String,
      required: true,
    },
    port: {
      type: Number,
      required: true,
    },
    db_password: {
      type: String,
      required: true,
    },
    db_user: {
      type: String,
      required: true,
    },
    access_token: {
      type: String,
      required: true,
    },
    // Set only for expiring Shopify offline tokens. A stored refresh_token is what marks a
    // credential as refreshable; legacy permanent tokens have none of these three fields.
    // refresh_token is never returned by the API.
    refresh_token: { type: String, select: false },
    access_token_expires_at: { type: Date },
    refresh_token_expires_at: { type: Date },
    api_version: {
      type: String,
      required: true,
    },
    app_id_mapping: {
      type: String,
      required: true,
    },
    brand_tag: {
      type: String,
      required: true,
    },
    db_database: {
      type: String,
      required: true,
      unique: true,
    },
    my_sql_url: {
      type: String,
      required: true,
    },
    shop_name: {
      type: String,
      required: true,
    },
    speed_key: {
      type: String,
      required: false,
      default: "",
    },
    store_timezone: {
      type: String,
      required: true,
    },
    currency: { type: String, match: /^[A-Z]{3}$/ },
    cron: { type: String, enum: ["0,30", "15,45"] },
    rto_tags: { type: [{ type: String, match: /^#[^\s#]+$/ }], default: undefined },
    intent_db_mapping: { type: Map, of: String },
    rto_assumption_period: {
      type: Number,
      min: 1,
      validate: Number.isSafeInteger,
    },
    client_id: { type: String, select: false, validate: isEncryptedAppCredential },
    client_secret: { type: String, select: false, validate: isEncryptedAppCredential },
    is_active: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: { createdAt: "created_at", updatedAt: "updated_at" },
    toObject: {
      flattenMaps: true,
      transform(_doc, result) {
        delete result.client_id;
        delete result.client_secret;
        delete result.refresh_token;
      },
    },
  },
);

// Pre-save encryption hook
pipelineCredsSchema.pre("save", async function () {
  // Encrypt db_password
  if (
    this.isModified("db_password") &&
    this.db_password &&
    !this.db_password.toString().includes(":")
  ) {
    this.db_password = encryptText(this.db_password);
  }

  // Encrypt access_token
  if (
    this.isModified("access_token") &&
    this.access_token &&
    !this.access_token.toString().includes(":")
  ) {
    this.access_token = encryptText(this.access_token);
  }

  // Encrypt refresh_token
  if (
    this.isModified("refresh_token") &&
    this.refresh_token &&
    !this.refresh_token.toString().includes(":")
  ) {
    this.refresh_token = encryptText(this.refresh_token);
  }

  // Encrypt speed_key
  if (
    this.isModified("speed_key") &&
    this.speed_key &&
    !this.speed_key.toString().includes(":")
  ) {
    this.speed_key = encryptText(this.speed_key);
  }
});

pipelineCredsSchema.statics.decrypt = decryptText;

module.exports = mongoose.model("PipelineCreds", pipelineCredsSchema);
