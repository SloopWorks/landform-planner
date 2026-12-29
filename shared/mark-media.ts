// File bytes travel separately from the annotation. Keep these limits consistent
// across file selection, offline re-import, the Worker and storage quotas.
export const MEDIA_MAX_FILE = 24 * 1024 * 1024;
export const MEDIA_MAX_TOTAL = 96 * 1024 * 1024;
export const MEDIA_MAX_ITEMS = 3;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const VIDEO_TYPES = ["video/mp4", "video/webm"] as const;
export const MEDIA_TYPES = [...IMAGE_TYPES, ...VIDEO_TYPES] as const;

/** Advisory camera observation. The mark carries the only map coordinates. */
export type FieldDetails = ({ placement: "gps"; accuracyM: number } | { placement: "map" | "mark" }) & {
  capturedAt?: number;
  bearing?: { degrees: number; source: "compass" | "manual" };
};

export interface MediaFile {
  field?: FieldDetails;
  kind: "image" | "video";
  fileId: string;
  mime: string;
  bytes: number;
}

export function mediaKind(mime: string) {
  if (IMAGE_TYPES.some((t) => t === mime)) return "image" as const;
  if (VIDEO_TYPES.some((t) => t === mime)) return "video" as const;
  return undefined;
}

// A strict container signature check, not a codec or full decode. No SVG,
// HTML, extension or uploader-supplied URL can determine the serving type.
export function matchesMedia(mime: string, bytes: Uint8Array) {
  const header = String.fromCharCode(...bytes.subarray(0, 64));
  switch (mime) {
    case "image/jpeg":
      return header.startsWith("\xff\xd8\xff");
    case "image/png":
      return header.startsWith("\x89PNG\r\n\x1a\n\0\0\0\rIHDR");
    case "image/webp":
      return header.startsWith("RIFF") && /^WEBPVP8[ LX]/.test(header.slice(8));
    case "video/webm":
      return header.startsWith("\x1a\x45\xdf\xa3") && header.includes("\x42\x82\x84webm");
    case "video/mp4":
      return (
        header.slice(4, 8) === "ftyp" &&
        /^(isom|iso[2-9]|avc1|mp4[12]|M4V |dash|MSNV|mp71|cmf[cs])$/.test(header.slice(8, 12))
      );
    default:
      return false;
  }
}

export function filesIn(annotations: { media?: readonly (MediaFile | { url: string })[] }[]) {
  return annotations.flatMap((a) => a.media?.filter((m): m is MediaFile => "fileId" in m) ?? []);
}
