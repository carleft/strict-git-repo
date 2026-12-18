import path from "node:path";

const ENV_ALLOWED_SUFFIXES = new Set(["example", "sample", "template", "dist", "defaults"]);
const KEY_NAMES = new Set(["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"]);
const KEY_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx"]);
const ALLOWED_EXTENSIONS = new Set([".pub", ".crt", ".cer", ".example", ".sample", ".template"]);

export function isSensitiveFile(filePath) {
  if (typeof filePath !== "string" || !filePath) return false;
  const base = path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
  if (!base) return false;

  if (base === ".env") return true;
  if (base.startsWith(".env.")) {
    const suffix = base.slice(".env.".length);
    if (ENV_ALLOWED_SUFFIXES.has(suffix)) return false;
    const ext = path.posix.extname(base);
    if (ALLOWED_EXTENSIONS.has(ext)) return false;
    return true;
  }

  const ext = path.posix.extname(base);
  if (ALLOWED_EXTENSIONS.has(ext)) return false;
  if (KEY_NAMES.has(base)) return true;
  if (KEY_EXTENSIONS.has(ext)) return true;
  return false;
}
