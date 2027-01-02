import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  REPOSITORY_URL,
  type AdminUpdateCheckResult,
  type UpdateCheckStatus,
} from '@seplex/shared';
import { AppError } from './errors.js';

const GITHUB_LATEST_RELEASE_API = 'https://api.github.com/repos/hyrchen/Seplex/releases/latest';
const UPDATE_CHECK_TIMEOUT_MS = 8000;
const RELEASE_NOTES_MAX_CHARS = 4000;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const SEMVER_RE = /^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split('.') : [];
  return { major, minor, patch, prerelease };
}

export function normalizeDisplayVersion(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'dev';
  if (parseSemver(trimmed)) {
    return trimmed.startsWith('v') || trimmed.startsWith('V')
      ? `v${trimmed.slice(1)}`
      : `v${trimmed}`;
  }
  return trimmed;
}

export function compareSemver(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  // SemVer 2.0.0：无预发布标识的正式版高于同主次补丁号的预发布版。
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const diff = Number(idA) - Number(idB);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else {
      return idA < idB ? -1 : 1;
    }
  }
  return 0;
}

export function determineUpdateStatus(
  currentVersion: string,
  latestVersion: string | null,
): UpdateCheckStatus {
  if (!latestVersion) return 'unknown';
  const cmp = compareSemver(currentVersion, latestVersion);
  if (cmp === null) return 'unknown';
  if (cmp < 0) return 'update_available';
  if (cmp === 0) return 'up_to_date';
  return 'ahead';
}

export function readServerVersion(packageJsonPath?: string): string {
  const target =
    packageJsonPath ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      return normalizeDisplayVersion(parsed.version);
    }
  } catch {
    // 读取失败时回退为 dev，避免影响服务启动。
  }
  return 'dev';
}

function sanitizeReleaseUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  return trimmed.startsWith(`${REPOSITORY_URL}/`) ? trimmed : null;
}

function sanitizeReleaseNotes(body: unknown): string | null {
  if (typeof body !== 'string') return null;
  const trimmed = body.trim();
  if (!trimmed) return null;
  return trimmed.length > RELEASE_NOTES_MAX_CHARS
    ? `${trimmed.slice(0, RELEASE_NOTES_MAX_CHARS).trimEnd()}…`
    : trimmed;
}

function sanitizeIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export async function fetchLatestGitHubRelease(options: {
  currentVersion: string;
  nowIso: string;
  fetchImpl?: typeof fetch;
}): Promise<AdminUpdateCheckResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  let res: Response;
  try {
    res = await fetchFn(GITHUB_LATEST_RELEASE_API, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Seplex/${options.currentVersion}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
      redirect: 'follow',
    });
  } catch {
    throw new AppError(
      502,
      API_ERROR_CODES.INTERNAL_ERROR,
      '无法连接 GitHub，请检查服务器网络后重试',
    );
  }

  if (res.status === 404) {
    return {
      checkedAt: options.nowIso,
      currentVersion: options.currentVersion,
      latestVersion: null,
      status: 'unknown',
      releaseName: null,
      releaseUrl: null,
      publishedAt: null,
      releaseNotes: null,
      cached: false,
    };
  }
  if (res.status === 403 || res.status === 429) {
    throw new AppError(502, API_ERROR_CODES.INTERNAL_ERROR, 'GitHub API 请求受限，请稍后再试');
  }
  if (!res.ok) {
    throw new AppError(502, API_ERROR_CODES.INTERNAL_ERROR, '获取 GitHub 最新发布信息失败');
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new AppError(502, API_ERROR_CODES.INTERNAL_ERROR, 'GitHub 返回数据格式异常');
  }
  if (!data || typeof data !== 'object') {
    throw new AppError(502, API_ERROR_CODES.INTERNAL_ERROR, 'GitHub 返回数据格式异常');
  }
  const record = data as Record<string, unknown>;
  const tagName = typeof record.tag_name === 'string' ? record.tag_name.trim() : '';
  if (!tagName) {
    throw new AppError(502, API_ERROR_CODES.INTERNAL_ERROR, 'GitHub 发布信息缺少版本号');
  }

  const latestVersion = normalizeDisplayVersion(tagName);
  const releaseName =
    typeof record.name === 'string' && record.name.trim() ? record.name.trim() : latestVersion;

  return {
    checkedAt: options.nowIso,
    currentVersion: options.currentVersion,
    latestVersion,
    status: determineUpdateStatus(options.currentVersion, latestVersion),
    releaseName,
    releaseUrl: sanitizeReleaseUrl(record.html_url),
    publishedAt: sanitizeIsoDate(record.published_at),
    releaseNotes: sanitizeReleaseNotes(record.body),
    cached: false,
  };
}
