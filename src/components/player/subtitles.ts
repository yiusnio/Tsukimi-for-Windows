export type SubtitleVerticalAlign = "bottom" | "middle" | "top";

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
  align: SubtitleVerticalAlign;
  /** Optional CSS hex color (#rrggbb) from ASS override or style */
  color?: string;
  /** True when custom ASS color has low luminance and needs a light halo */
  darkText?: boolean;
}

interface AssStyleMeta {
  align: SubtitleVerticalAlign;
  color?: { hex: string; dark: boolean };
}

function mapAssNumpadAlign(code: number): SubtitleVerticalAlign {
  if (code >= 7 && code <= 9) return "top";
  if (code >= 4 && code <= 6) return "middle";
  return "bottom";
}

function mapLegacySsaAlign(code: number): SubtitleVerticalAlign {
  if (code >= 5 && code <= 7) return "top";
  if (code >= 9 && code <= 11) return "middle";
  return "bottom";
}

/**
 * Parses ASS BGR / ABGR color string like `&H0080FF&`, `&H000080FF`, or `0080FF`.
 * Returns undefined for nearly-transparent colors (ASS alpha >= 0xE0, where 0x00 is opaque).
 */
function parseAssColor(raw: string): { hex: string; dark: boolean } | undefined {
  const cleaned = raw.trim().replace(/^&?H/i, "").replace(/&$/, "");
  if (!/^[0-9a-fA-F]{1,8}$/.test(cleaned)) return undefined;
  const padded = cleaned.padStart(8, "0");
  const hasAlpha = cleaned.length > 6;
  const alpha = hasAlpha ? parseInt(padded.slice(0, 2), 16) : 0;
  if (alpha >= 0xe0) return undefined;

  const b = parseInt(padded.slice(2, 4), 16);
  const g = parseInt(padded.slice(4, 6), 16);
  const r = parseInt(padded.slice(6, 8), 16);
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  const hex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b
    .toString(16)
    .padStart(2, "0")}`;
  return { hex: hex.toLowerCase(), dark: luminance < 85 };
}

function parseAssTimestamp(raw: string): number {
  const m = raw
    .trim()
    .match(/^(\d+):(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return NaN;
  const hours = parseInt(m[1], 10);
  const mins = parseInt(m[2], 10);
  const secs = parseInt(m[3], 10);
  const fracRaw = m[4] || "0";
  const frac =
    fracRaw.length === 1
      ? parseInt(fracRaw, 10) / 10
      : fracRaw.length === 2
        ? parseInt(fracRaw, 10) / 100
        : parseInt(fracRaw.slice(0, 3), 10) / 1000;
  return hours * 3600 + mins * 60 + secs + frac;
}

function splitAssRow(payload: string, columnCount: number): string[] {
  if (columnCount <= 1) return [payload.trim()];
  const result: string[] = [];
  let cursor = 0;
  for (let i = 0; i < columnCount - 1; i++) {
    const comma = payload.indexOf(",", cursor);
    if (comma === -1) {
      result.push(payload.slice(cursor).trim());
      return result;
    }
    result.push(payload.slice(cursor, comma).trim());
    cursor = comma + 1;
  }
  result.push(payload.slice(cursor));
  return result;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, "\u00A0")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&");
}

function cleanAssDialogueText(
  rawText: string,
  baseStyle: AssStyleMeta | undefined,
  playResY: number
): { text: string; align: SubtitleVerticalAlign; color?: string; darkText?: boolean } | null {
  let align: SubtitleVerticalAlign = baseStyle?.align ?? "bottom";
  let explicitAlign = false;
  let activeColor = baseStyle?.color;
  let drawingScale = 0;
  let posY: number | null = null;
  let out = "";

  let idx = 0;
  while (idx < rawText.length) {
    const open = rawText.indexOf("{", idx);
    if (open === -1) {
      if (drawingScale === 0) out += rawText.slice(idx);
      break;
    }
    if (open > idx && drawingScale === 0) {
      out += rawText.slice(idx, open);
    }
    const close = rawText.indexOf("}", open + 1);
    if (close === -1) {
      if (drawingScale === 0) out += rawText.slice(open);
      break;
    }

    const tagBlock = rawText.slice(open + 1, close);
    if (tagBlock.includes("\\")) {
      if (/(?:^|\\)r(?![a-zA-Z])/.test(tagBlock)) {
        activeColor = baseStyle?.color;
        drawingScale = 0;
      }
      const anMatch = tagBlock.match(/\\an([1-9])/);
      if (anMatch) {
        align = mapAssNumpadAlign(parseInt(anMatch[1], 10));
        explicitAlign = true;
      } else {
        const legacyAMatch = tagBlock.match(/\\a(10|11|[1-9])(?![a-zA-Z0-9])/);
        if (legacyAMatch) {
          align = mapLegacySsaAlign(parseInt(legacyAMatch[1], 10));
          explicitAlign = true;
        }
      }

      const posMatch = tagBlock.match(/\\pos\s*\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/);
      if (posMatch) {
        const parsedY = parseFloat(posMatch[2]);
        if (Number.isFinite(parsedY)) posY = parsedY;
      }

      const pMatches = [...tagBlock.matchAll(/\\p(\d+)(?![a-zA-Z])/g)];
      if (pMatches.length > 0) {
        drawingScale = parseInt(pMatches[pMatches.length - 1][1], 10) || 0;
      }

      const colorMatches = [
        ...tagBlock.matchAll(/\\(?:1?c)\s*(&?H[0-9a-fA-F]{1,8}&?)/gi),
      ];
      if (colorMatches.length > 0) {
        const parsed = parseAssColor(colorMatches[colorMatches.length - 1][1]);
        if (parsed) activeColor = parsed;
      }
    }

    idx = close + 1;
  }

  if (!explicitAlign && posY !== null && playResY > 0 && posY >= 0 && posY <= playResY * 0.24) {
    align = "top";
  }

  const formatted = out
    .replace(/\\[Nn]/g, "\n")
    .replace(/\\h/g, "\u00A0")
    .replace(/\\\{/g, "{")
    .replace(/\\\}/g, "}");

  const lines = formatted
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const isDefaultWhite = !activeColor || activeColor.hex === "#ffffff";
  return {
    text: lines.join("\n"),
    align,
    color: isDefaultWhite ? undefined : activeColor?.hex,
    darkText: isDefaultWhite ? undefined : activeColor?.dark,
  };
}

export function parseAssSubtitles(input: string): SubtitleCue[] {
  const lines = input.split("\n");
  let section = "";
  let isLegacySsaStyle = false;
  let playResY = 1080;

  const styles = new Map<string, AssStyleMeta>();
  let styleCols: string[] = [];
  let eventCols = [
    "layer",
    "start",
    "end",
    "style",
    "name",
    "marginl",
    "marginr",
    "marginv",
    "effect",
    "text",
  ];

  const cues: SubtitleCue[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith(";")) continue;

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      section = trimmed.slice(1, -1).trim().toLowerCase();
      isLegacySsaStyle = section === "v4 styles";
      continue;
    }

    if (section === "script info") {
      const resMatch = trimmed.match(/^PlayResY\s*:\s*(\d+)/i);
      if (resMatch) {
        const y = parseInt(resMatch[1], 10);
        if (y > 0) playResY = y;
      }
      continue;
    }

    if (section === "v4+ styles" || section === "v4 styles") {
      if (/^Format\s*:/i.test(trimmed)) {
        const payload = trimmed.slice(trimmed.indexOf(":") + 1);
        styleCols = payload.split(",").map((c) => c.trim().toLowerCase());
      } else if (/^Style\s*:/i.test(trimmed) && styleCols.length > 0) {
        const payload = trimmed.slice(trimmed.indexOf(":") + 1);
        const cols = splitAssRow(payload, styleCols.length);
        const nameIdx = styleCols.indexOf("name");
        const alignIdx = styleCols.indexOf("alignment");
        const colorIdx = styleCols.indexOf("primarycolour");
        const rawName = (nameIdx >= 0 ? cols[nameIdx] : "")?.trim().replace(/^\*/, "");
        if (!rawName) continue;
        const alignCode = alignIdx >= 0 ? parseInt(cols[alignIdx] || "", 10) : NaN;
        const align = Number.isFinite(alignCode)
          ? isLegacySsaStyle
            ? mapLegacySsaAlign(alignCode)
            : mapAssNumpadAlign(alignCode)
          : "bottom";
        const color = colorIdx >= 0 && cols[colorIdx] ? parseAssColor(cols[colorIdx]) : undefined;
        styles.set(rawName.toLowerCase(), { align, color });
      }
      continue;
    }

    if (section === "events" || section === "") {
      if (/^Format\s*:/i.test(trimmed)) {
        const payload = trimmed.slice(trimmed.indexOf(":") + 1);
        const parsedCols = payload
          .split(",")
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean);
        if (parsedCols.length >= 3) eventCols = parsedCols;
        continue;
      }

      if (!/^Dialogue\s*:/i.test(trimmed)) continue;
      const payload = trimmed.slice(trimmed.indexOf(":") + 1);
      const fields = splitAssRow(payload, eventCols.length);
      const startIdx = eventCols.indexOf("start");
      const endIdx = eventCols.indexOf("end");
      const styleIdx = eventCols.indexOf("style");
      const textIdx = eventCols.indexOf("text");
      if (startIdx < 0 || endIdx < 0 || textIdx < 0) continue;

      const start = parseAssTimestamp(fields[startIdx] || "");
      const end = parseAssTimestamp(fields[endIdx] || "");
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

      const styleKey = (styleIdx >= 0 ? fields[styleIdx] : "default")
        ?.trim()
        .replace(/^\*/, "")
        .toLowerCase();
      const baseStyle = (styleKey && styles.get(styleKey)) || styles.get("default");
      const cleaned = cleanAssDialogueText(fields[textIdx] || "", baseStyle, playResY);
      if (!cleaned) continue;

      cues.push({
        start,
        end,
        text: cleaned.text,
        align: cleaned.align,
        color: cleaned.color,
        darkText: cleaned.darkText,
      });
    }
  }

  return sortAndDedupeCues(cues);
}

function parseVttOrSrtTimestamp(raw: string): number {
  const m = raw
    .trim()
    .match(/^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return NaN;
  const hours = m[1] ? parseInt(m[1], 10) : 0;
  const mins = parseInt(m[2], 10);
  const secs = parseInt(m[3], 10);
  const ms = parseInt(m[4].padEnd(3, "0").slice(0, 3), 10);
  return hours * 3600 + mins * 60 + secs + ms / 1000;
}

const TIMING_ARROW_RE =
  /^((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})(?:\s+(.*))?$/;

export function parseVttOrSrtSubtitles(input: string): SubtitleCue[] {
  const lines = input.split("\n");
  const cues: SubtitleCue[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line || /^WEBVTT(\s|$)/i.test(line)) {
      i++;
      continue;
    }

    if (/^(NOTE|STYLE|REGION)(\s|$)/i.test(line)) {
      i++;
      while (i < lines.length && lines[i].trim() !== "") i++;
      continue;
    }

    let timingMatch = line.match(TIMING_ARROW_RE);
    if (!timingMatch && i + 1 < lines.length) {
      const nextMatch = lines[i + 1].trim().match(TIMING_ARROW_RE);
      if (nextMatch) {
        timingMatch = nextMatch;
        i += 2;
      }
    } else if (timingMatch) {
      i++;
    }

    if (!timingMatch) {
      i++;
      continue;
    }

    const start = parseVttOrSrtTimestamp(timingMatch[1]);
    const end = parseVttOrSrtTimestamp(timingMatch[2]);
    const settings = timingMatch[3] || "";

    const payloadLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== "") {
      payloadLines.push(lines[i]);
      i++;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    let align: SubtitleVerticalAlign = "bottom";
    const lineSetting = settings.match(/\bline:(-?\d+(?:\.\d+)?)(%)?/i);
    if (lineSetting) {
      const val = parseFloat(lineSetting[1]);
      if (lineSetting[2] === "%" ? val >= 0 && val <= 30 : val >= 0 && val <= 3) {
        align = "top";
      }
    }

    const rawBody = payloadLines.join("\n");
    const anMatch = rawBody.match(/\{\\an([1-9])[^}]*\}/);
    if (anMatch) {
      align = mapAssNumpadAlign(parseInt(anMatch[1], 10));
    }

    const stripped = decodeHtmlEntities(
      rawBody
        .replace(/\{[^}]*\}/g, "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/?[a-zA-Z0-9._:-]+(?:\s[^>]*)?>/g, "")
        .replace(/<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>/g, "")
    );

    const cleanedLines = stripped
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (cleanedLines.length === 0) continue;

    cues.push({
      start,
      end,
      text: cleanedLines.join("\n"),
      align,
    });
  }

  return sortAndDedupeCues(cues);
}

function sortAndDedupeCues(cues: SubtitleCue[]): SubtitleCue[] {
  if (cues.length <= 1) return cues;
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  const deduped: SubtitleCue[] = [];
  for (const cue of cues) {
    const prev = deduped[deduped.length - 1];
    if (
      prev &&
      Math.abs(prev.start - cue.start) < 0.02 &&
      Math.abs(prev.end - cue.end) < 0.02 &&
      prev.align === cue.align &&
      prev.text === cue.text
    ) {
      if (!prev.color && cue.color) {
        prev.color = cue.color;
        prev.darkText = cue.darkText;
      }
      continue;
    }
    deduped.push(cue);
  }
  return deduped;
}

export function parseSubtitles(
  content: string,
  formatHint?: "ass" | "srt" | "vtt"
): SubtitleCue[] {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return [];

  if (
    /^\s*\[Script Info\]/im.test(normalized) ||
    /^\s*\[V4\+?\s+Styles\]/im.test(normalized) ||
    /^\s*Dialogue\s*:/im.test(normalized)
  ) {
    return parseAssSubtitles(normalized);
  }

  if (formatHint === "ass" && !TIMING_ARROW_RE.test(normalized)) {
    return parseAssSubtitles(normalized);
  }

  return parseVttOrSrtSubtitles(normalized);
}

export function findActiveSubtitleCues(cues: SubtitleCue[], timeSec: number): SubtitleCue[] {
  if (cues.length === 0 || !Number.isFinite(timeSec) || timeSec < 0) return [];
  // Binary search for the first cue with start > timeSec
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= timeSec) lo = mid + 1;
    else hi = mid;
  }

  const active: SubtitleCue[] = [];
  for (let i = 0; i < lo; i++) {
    const cue = cues[i];
    if (cue.end > timeSec) {
      active.push(cue);
    }
  }
  return active;
}
