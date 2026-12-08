import fs from 'fs/promises';
import path from 'path';

const DEFAULT_MAX_PRIVATE_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2GB
const USAGE_CACHE_TTL_MS = 30_000;

let cachedUsage: { value: number; expiresAt: number } | null = null;

function getPrivateRoots(): string[] {
  const roots = [
    process.env.PRIVATE_UPLOAD_ROOT
      ? path.resolve(/* turbopackIgnore: true */ process.env.PRIVATE_UPLOAD_ROOT)
      : path.join(process.cwd(), 'private', 'uploads'),
    process.env.CERTIFICATE_ARTIFACT_ROOT
      ? path.resolve(/* turbopackIgnore: true */ process.env.CERTIFICATE_ARTIFACT_ROOT)
      : path.join(process.cwd(), 'private', 'certificates'),
  ];
  return [...new Set(roots)];
}

export function getMaxPrivateUploadBytes(): number {
  const parsed = Number.parseInt(process.env.MAX_PRIVATE_UPLOAD_BYTES || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_PRIVATE_UPLOAD_BYTES;
}

async function directorySize(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await directorySize(full);
    } else if (entry.isFile()) {
      try {
        const stat = await fs.stat(full);
        total += stat.size;
      } catch {
        // 文件在扫描过程中被删除，忽略
      }
    }
  }
  return total;
}

export async function getPrivateStorageBytes(): Promise<number> {
  if (cachedUsage && cachedUsage.expiresAt > Date.now()) {
    return cachedUsage.value;
  }
  let value = 0;
  for (const root of getPrivateRoots()) {
    value += await directorySize(root);
  }
  cachedUsage = { value, expiresAt: Date.now() + USAGE_CACHE_TTL_MS };
  return value;
}

export function invalidateStorageUsageCache(): void {
  cachedUsage = null;
}

export async function wouldExceedPrivateQuota(additionalBytes: number): Promise<boolean> {
  const used = await getPrivateStorageBytes();
  return used + Math.max(0, additionalBytes) > getMaxPrivateUploadBytes();
}


export class PrivateStorageQuotaError extends Error {
  constructor() {
    super("PRIVATE_STORAGE_QUOTA_EXCEEDED");
    this.name = "PrivateStorageQuotaError";
  }
}

let reservationQueue: Promise<void> = Promise.resolve();

export async function withPrivateStorageReservation<T>(
  additionalBytes: number,
  run: () => Promise<T>
): Promise<T> {
  const previous = reservationQueue;
  let release: () => void = () => {};
  reservationQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;

  const reservedBytes = Math.max(0, additionalBytes);
  let used: number | null = null;
  try {
    used = await getPrivateStorageBytes();
    if (used + reservedBytes > getMaxPrivateUploadBytes()) {
      throw new PrivateStorageQuotaError();
    }
    cachedUsage = {
      value: used + reservedBytes,
      expiresAt: Date.now() + USAGE_CACHE_TTL_MS,
    };
    return await run();
  } catch (error) {
    if (used !== null) {
      cachedUsage = {
        value: Math.max(0, used),
        expiresAt: Date.now() + USAGE_CACHE_TTL_MS,
      };
    }
    throw error;
  } finally {
    release();
  }
}
