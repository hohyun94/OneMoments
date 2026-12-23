/**
 * 첨부 파일 미리보기 종류.
 *
 * 브라우저가 별도 라이브러리 없이 표시할 수 있는 형식만 고른다.
 * PDF·텍스트 계열·동영상은 지원하고, Office 문서 등은 다운로드로 남긴다.
 */
export type AttachmentPreviewKind = "pdf" | "text" | "video";

export const MAX_TEXT_PREVIEW_BYTES = 20_000;

const TEXT_MIMES = new Set([
  "application/csv",
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
]);

const TEXT_EXTENSIONS = /\.(txt|csv|tsv|log|md|markdown|json|xml|ya?ml|ini|conf|toml)$/i;
const PDF_EXTENSIONS = /\.pdf$/i;
const VIDEO_EXTENSIONS = /\.(mp4|webm|ogv|mov|m4v)$/i;

/** 파일명·MIME으로 미리보기 종류를 판별한다. 지원하지 않으면 null. */
export function attachmentPreviewKind(
  name: string,
  mime: string,
): AttachmentPreviewKind | null {
  const normalizedMime = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  if (normalizedMime === "application/pdf" || PDF_EXTENSIONS.test(name)) return "pdf";
  if (normalizedMime.startsWith("video/") || VIDEO_EXTENSIONS.test(name)) return "video";
  if (
    normalizedMime.startsWith("text/") ||
    TEXT_MIMES.has(normalizedMime) ||
    TEXT_EXTENSIONS.test(name)
  ) {
    return "text";
  }
  return null;
}
