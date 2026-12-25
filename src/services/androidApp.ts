import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

/** 배포 디렉터리의 매니페스트 파일명. `scripts/android-apk-publish.mjs` 가 갱신한다. */
export const ANDROID_RELEASE_MANIFEST = "latest.json";

// 경로 탈출 방지: 파일명은 배포 디렉터리 안의 단일 `.apk` 파일 이름만 허용한다.
const apkFileNameSchema = z
  .string()
  .min(5)
  .max(128)
  .regex(/^[A-Za-z0-9._-]+\.apk$/, "APK file must be a plain file name inside the release directory");

const releaseManifestSchema = z.object({
  versionCode: z.number().int().min(1),
  versionName: z.string().min(1).max(64),
  file: apkFileNameSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  publishedAt: z.string().optional(),
  notes: z.string().max(500).optional(),
});

export interface AndroidRelease {
  versionCode: number;
  versionName: string;
  file: string;
  sha256: string;
  /** APK 실제 크기(stat 기준). */
  sizeBytes: number;
  publishedAt?: string;
  notes?: string;
}

/**
 * 배포 디렉터리의 `latest.json` 을 읽어 최신 APK 릴리스 정보를 반환한다.
 *
 * - 매니페스트가 없거나, 형식이 잘못됐거나, APK 파일이 없으면 `null`(아직 배포 전).
 * - `file` 은 basename + `.apk` 만 허용하므로 디렉터리 밖 파일을 노출하지 않는다.
 */
export async function readAndroidRelease(dir: string): Promise<AndroidRelease | null> {
  try {
    const raw = JSON.parse(
      await readFile(path.join(dir, ANDROID_RELEASE_MANIFEST), "utf8"),
    ) as unknown;
    const parsed = releaseManifestSchema.safeParse(raw);
    if (!parsed.success) return null;
    if (path.basename(parsed.data.file) !== parsed.data.file) return null;
    const info = await stat(path.join(dir, parsed.data.file));
    if (!info.isFile()) return null;
    return { ...parsed.data, sizeBytes: info.size };
  } catch {
    return null;
  }
}

/** 운영 컨테이너의 APK 자동 다운로드 상태 파일명(선택). */
export const ANDROID_BOOTSTRAP_STATUS = ".android-release-status.json";

export interface AndroidBootstrapStatus {
  at: string;
  ok: boolean;
  phase?: string;
  error?: string;
  versionCode?: number;
  versionName?: string;
  file?: string;
  skipped?: boolean;
  reason?: string;
  manifestUrl?: string;
}

const bootstrapStatusSchema = z.object({
  at: z.string(),
  ok: z.boolean(),
  phase: z.string().max(32).optional(),
  error: z.string().max(500).optional(),
  versionCode: z.number().int().positive().optional(),
  versionName: z.string().max(64).optional(),
  file: apkFileNameSchema.optional(),
  skipped: z.boolean().optional(),
  reason: z.string().max(100).optional(),
  manifestUrl: z.string().max(500).optional(),
});

/** bootstrap 이 남긴 마지막 상태를 읽는다. 없거나 손상됐으면 null. */
export async function readAndroidBootstrapStatus(
  dir: string,
): Promise<AndroidBootstrapStatus | null> {
  try {
    const raw = JSON.parse(
      await readFile(path.join(dir, ANDROID_BOOTSTRAP_STATUS), "utf8"),
    ) as unknown;
    const parsed = bootstrapStatusSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** 릴리스 APK 의 절대/상대 경로(호출 전 `readAndroidRelease` 로 검증된 값만 넘긴다). */
export function androidReleaseApkPath(dir: string, release: AndroidRelease): string {
  return path.join(dir, release.file);
}