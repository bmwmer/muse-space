/**
 * Download the pinned Xray core release (XTLS/Xray-core, MPL-2.0) and
 * verify its SHA-256 against the official release digest before
 * extracting it as a Tauri sidecar binary. The binary is never
 * committed to git. Xray powers only the optional VLESS/VMess route;
 * WireGuard (wireproxy) remains the default.
 *
 * Usage: node scripts/fetch-xray.mjs [--all] [target-triple ...]
 * Example: node scripts/fetch-xray.mjs x86_64-pc-windows-msvc
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const VERSION = "v26.11.9";
const BASE = `https://github.com/XTLS/Xray-core/releases/download/${VERSION}`;

// SHA-256 values from the official v26.11.9 *.dgst files.
const ASSETS = {
  "x86_64-pc-windows-msvc": {
    file: "Xray-windows-64.zip",
    sha256: "1262522266337b824f07beb8e1375786b437683b3890105469088f8e17e0a69d",
    exe: "xray.exe",
  },
  "aarch64-pc-windows-msvc": {
    file: "Xray-windows-arm64-v8a.zip",
    sha256: "9fdd48ff890e54ffdc37f92df9037c940fe4d4f914755b70cc644b97e9678a83",
    exe: "xray.exe",
  },
  "x86_64-apple-darwin": {
    file: "Xray-macos-64.zip",
    sha256: "488963e676e06f5e48547f9dd38116aaca8de4234959b4272ae8f284e658dfd0",
    exe: "xray",
  },
  "aarch64-apple-darwin": {
    file: "Xray-macos-arm64-v8a.zip",
    sha256: "233f0c66681cd0726f81a6b2b6ed6a5710869e312047b522e46ed53035bebd26",
    exe: "xray",
  },
  "x86_64-unknown-linux-gnu": {
    file: "Xray-linux-64.zip",
    sha256: "b651f7e1d9966ee2c1b1ee1bf8b52c72771824d3065dce96bbc8bcc19ed95f82",
    exe: "xray",
  },
  "aarch64-unknown-linux-gnu": {
    file: "Xray-linux-arm64-v8a.zip",
    sha256: "64ed6858982a7f5eb85d88b811089063bd4f17561f4c8f44e0f1dc8e6f6430be",
    exe: "xray",
  },
};

function hostTriple() {
  const key = `${process.platform}-${process.arch}`;
  const map = {
    "win32-x64": "x86_64-pc-windows-msvc",
    "win32-arm64": "aarch64-pc-windows-msvc",
    "darwin-x64": "x86_64-apple-darwin",
    "darwin-arm64": "aarch64-apple-darwin",
    "linux-x64": "x86_64-unknown-linux-gnu",
    "linux-arm64": "aarch64-unknown-linux-gnu",
  };
  if (!map[key]) throw new Error(`Unsupported host platform: ${key}`);
  return map[key];
}

/**
 * Extract one named file from a zip buffer. Deliberately minimal
 * (stored + deflate entries, central-directory lookup): the release
 * zips are flat, and this avoids depending on a system unzip/tar
 * whose zip support differs per OS (GNU tar cannot read zip).
 */
function extractZipEntry(buf, wantedName) {
  // End of central directory record: scan backwards for signature.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 65536; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a zip file (no end-of-directory record).");
  const entries = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries; n++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("Corrupt zip central directory.");
    }
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (name === wantedName) {
      if (buf.readUInt32LE(localOffset) !== 0x04034b50) {
        throw new Error("Corrupt zip local header.");
      }
      const localNameLength = buf.readUInt16LE(localOffset + 26);
      const localExtraLength = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = buf.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return Buffer.from(compressed);
      if (method === 8) return zlib.inflateRawSync(compressed);
      throw new Error(`Unsupported zip compression method ${method}.`);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error(`${wantedName} was not found inside the release zip.`);
}

async function fetchOne(triple) {
  const asset = ASSETS[triple];
  if (!asset) {
    throw new Error(
      `Unknown target: ${triple}. Options: ${Object.keys(ASSETS).join(", ")}`,
    );
  }
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const destDir = path.join(root, "src-tauri", "binaries");
  fs.mkdirSync(destDir, { recursive: true });
  const destName = triple.includes("windows")
    ? `xray-${triple}.exe`
    : `xray-${triple}`;
  const destExe = path.join(destDir, destName);

  const url = `${BASE}/${asset.file}`;
  console.log(`[xray] downloading ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const digest = crypto.createHash("sha256").update(buf).digest("hex");
  if (digest !== asset.sha256) {
    throw new Error(
      `SHA-256 mismatch for ${asset.file}!\n  expected ${asset.sha256}\n  got      ${digest}\nBinary rejected.`,
    );
  }
  console.log(`[xray] sha256 OK ${asset.file}`);
  fs.writeFileSync(destExe, extractZipEntry(buf, asset.exe));
  if (process.platform !== "win32") fs.chmodSync(destExe, 0o755);
  console.log(`[xray] ready: src-tauri/binaries/${destName}`);
}

async function main() {
  const args = process.argv.slice(2);
  let targets;
  if (args.includes("--all")) targets = Object.keys(ASSETS);
  else if (args.length) targets = args;
  else targets = [hostTriple()];
  for (const target of targets) await fetchOne(target);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
