/**
 * Download the pinned wireproxy release (windtf/wireproxy, ISC) and verify
 * its SHA-256 against the official release checksums before extracting it
 * as a Tauri sidecar binary. The binary is never committed to git.
 *
 * Usage: node scripts/fetch-wireproxy.mjs [--all] [target-triple ...]
 * Example: node scripts/fetch-wireproxy.mjs x86_64-pc-windows-msvc
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const VERSION = "v1.1.3";
const BASE = `https://github.com/windtf/wireproxy/releases/download/${VERSION}`;

// SHA-256 values from the official v1.1.3 checksums.txt.
const ASSETS = {
  "x86_64-pc-windows-msvc": {
    file: "wireproxy_windows_amd64.tar.gz",
    sha256: "bce041ea9fe0f8a3351301dcbe29cdf6a523bb25cf9c62f17ebb5699a8051d0f",
    exe: "wireproxy.exe",
  },
  "x86_64-apple-darwin": {
    file: "wireproxy_darwin_amd64.tar.gz",
    sha256: "5d89742a0f381d9508d3ad828a0d300dceee24fa49015427eaff42a23f7a50bd",
    exe: "wireproxy",
  },
  "aarch64-apple-darwin": {
    file: "wireproxy_darwin_arm64.tar.gz",
    sha256: "28d34342c48c309b628d9c06ab4efc05b82fba49821f360605c02139c02547a5",
    exe: "wireproxy",
  },
  "x86_64-unknown-linux-gnu": {
    file: "wireproxy_linux_amd64.tar.gz",
    sha256: "e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c",
    exe: "wireproxy",
  },
  "aarch64-unknown-linux-gnu": {
    file: "wireproxy_linux_arm64.tar.gz",
    sha256: "370e00bd2167960d1ecd1c3c1439715bbaa94a0a110a2040468670c9af6021b6",
    exe: "wireproxy",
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

// Upstream publishes no Windows ARM64 archive (only 386/amd64),
// so that one sidecar is built from the pinned source tag with
// the Go toolchain; the module proxy checksum database verifies
// the module bytes. The PE machine type is checked afterwards so
// an amd64 binary can never ship mislabeled as ARM64.
async function buildWindowsArm64(root) {
  const destDir = path.join(root, "src-tauri", "binaries");
  fs.mkdirSync(destDir, { recursive: true });
  const destExe = path.join(
    destDir,
    "wireproxy-aarch64-pc-windows-msvc.exe",
  );
  const gobin = fs.mkdtempSync(path.join(destDir, ".gobin-"));
  try {
    console.log(`[wireproxy] building ${VERSION} for windows/arm64`);
    execFileSync(
      "go",
      ["install", `github.com/windtf/wireproxy/cmd/wireproxy@${VERSION}`],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          GOOS: "windows",
          GOARCH: "arm64",
          CGO_ENABLED: "0",
          GOBIN: gobin,
        },
      },
    );
    const built = path.join(gobin, "wireproxy.exe");
    const head = fs.readFileSync(built).subarray(0, 4096);
    const pe = head.readUInt32LE(0x3c);
    if (head.toString("ascii", pe, pe + 4) !== "PE\0\0") {
      throw new Error("Built wireproxy is not a PE executable.");
    }
    const machine = head.readUInt16LE(pe + 4);
    if (machine !== 0xaa64) {
      throw new Error(
        `Built wireproxy machine 0x${machine.toString(16)} != ARM64 0xaa64.`,
      );
    }
    fs.copyFileSync(built, destExe);
  } finally {
    fs.rmSync(gobin, { recursive: true, force: true });
  }
  console.log("[wireproxy] ready: src-tauri/binaries/wireproxy-aarch64-pc-windows-msvc.exe");
}

async function fetchOne(triple) {
  if (triple === "aarch64-pc-windows-msvc") {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
    return buildWindowsArm64(root);
  }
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
    ? `wireproxy-${triple}.exe`
    : `wireproxy-${triple}`;
  const destExe = path.join(destDir, destName);

  const url = `${BASE}/${asset.file}`;
  console.log(`[wireproxy] downloading ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const digest = crypto.createHash("sha256").update(buf).digest("hex");
  if (digest !== asset.sha256) {
    throw new Error(
      `SHA-256 mismatch for ${asset.file}!\n  expected ${asset.sha256}\n  got      ${digest}\nBinary rejected.`,
    );
  }
  console.log(`[wireproxy] sha256 OK ${asset.file}`);

  const tmpDir = fs.mkdtempSync(path.join(destDir, ".extract-"));
  const tmpTar = path.join(tmpDir, asset.file);
  fs.writeFileSync(tmpTar, buf);
  try {
    // tar ships with Windows 10+, macOS, and Linux.
    execFileSync("tar", ["-xzf", tmpTar, "-C", tmpDir], { stdio: "inherit" });
    const extracted = path.join(tmpDir, asset.exe);
    if (!fs.existsSync(extracted)) {
      throw new Error(
        `After extraction, ${asset.exe} was not found. Contents: ${fs.readdirSync(tmpDir).join(", ")}`,
      );
    }
    fs.copyFileSync(extracted, destExe);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  if (process.platform !== "win32") fs.chmodSync(destExe, 0o755);
  console.log(`[wireproxy] ready: src-tauri/binaries/${destName}`);
}

async function main() {
  const args = process.argv.slice(2);
  let targets;
  if (args.includes("--all"))
    targets = [...Object.keys(ASSETS), "aarch64-pc-windows-msvc"];
  else if (args.length) targets = args;
  else targets = [hostTriple()];
  for (const target of targets) await fetchOne(target);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
