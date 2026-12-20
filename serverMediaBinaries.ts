import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

interface InstallerModule {
  path?: string;
}

function loadInstallerPath(pkgName: string): string | undefined {
  try {
    const mod = require(pkgName) as InstallerModule | null | undefined;
    return typeof mod?.path === 'string' && mod.path.trim() ? mod.path.trim() : undefined;
  } catch {
    return undefined;
  }
}

function ensureExecutable(filePath: string): void {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
  } catch {
    try {
      fs.chmodSync(filePath, 0o755);
    } catch {
      // Ignore chmod errors on read-only filesystems; execFile/spawn will report if unexecutable.
    }
  }
}

function resolveBinaryPath(
  envValue: string | undefined,
  installerPkg: string,
  fallbackCommand: 'ffmpeg' | 'ffprobe',
): string {
  const explicit = envValue?.trim();
  if (explicit) {
    if (fs.existsSync(explicit)) {
      ensureExecutable(explicit);
    }
    return explicit;
  }

  const installerPath = loadInstallerPath(installerPkg);
  if (installerPath && fs.existsSync(installerPath)) {
    ensureExecutable(installerPath);
    return installerPath;
  }

  return fallbackCommand;
}

export const FFMPEG_PATH = resolveBinaryPath(
  process.env.FFMPEG_PATH,
  '@ffmpeg-installer/ffmpeg',
  'ffmpeg',
);

export const FFPROBE_PATH = resolveBinaryPath(
  process.env.FFPROBE_PATH,
  '@ffprobe-installer/ffprobe',
  'ffprobe',
);
