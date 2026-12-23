import { describe, expect, it } from "vitest";

import { attachmentPreviewKind, MAX_TEXT_PREVIEW_BYTES } from "./attachmentPreview.ts";

describe("attachment preview kind", () => {
  it("supports PDF, text/CSV/JSON, and video", () => {
    expect(attachmentPreviewKind("report.pdf", "application/pdf")).toBe("pdf");
    expect(attachmentPreviewKind("report.pdf", "application/octet-stream")).toBe("pdf");
    expect(attachmentPreviewKind("notes.txt", "text/plain")).toBe("text");
    expect(attachmentPreviewKind("data.csv", "text/csv")).toBe("text");
    expect(attachmentPreviewKind("data.json", "application/json")).toBe("text");
    expect(attachmentPreviewKind("clip.mp4", "video/mp4")).toBe("video");
    expect(attachmentPreviewKind("clip.mov", "application/octet-stream")).toBe("video");
  });

  it("does not preview unsupported office files or binary formats", () => {
    expect(attachmentPreviewKind("report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBeNull();
    expect(attachmentPreviewKind("archive.zip", "application/zip")).toBeNull();
    expect(attachmentPreviewKind("photo.jpg", "image/jpeg")).toBeNull();
  });

  it("keeps text preview bounded", () => {
    expect(MAX_TEXT_PREVIEW_BYTES).toBeGreaterThan(0);
    expect(MAX_TEXT_PREVIEW_BYTES).toBeLessThanOrEqual(64_000);
  });
});
