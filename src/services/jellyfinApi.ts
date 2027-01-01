import {
  ActivityLogEntry,
  ItemImageInfo,
  ItemsResult,
  LyricLine,
  MediaItem,
  MediaSource,
  MediaStream,
  RemoteImageInfo,
  RemoteSearchResult,
  ScheduledTask,
  ServerAccount,
  ServerSession,
  ServerSystemInfo,
} from "../types/media";
import {
  backendApiRequest,
  getRuntimeProxyCapability,
  isTauriEnv,
  uploadItemImageBase64,
} from "./bridge";
import {
  DEMO_ITEMS,
  DEMO_LIBRARIES,
  DEMO_LYRICS,
  getDemoAudioDataUri,
  getDemoDashboard,
  getDemoPerson,
  getDemoRemoteImages,
  getDemoRemoteSearch,
  queryDemoItems,
} from "./demoData";

// 列表与海报墙仅拉取展示所需字段，避免在 120 条批量查询中把 People / MediaSources / MediaStreams 一并拉回导致响应膨胀
const LIST_FIELDS =
  "Overview,Genres,ProductionYear,PremiereDate,CommunityRating,OfficialRating,RunTimeTicks,ParentId,PrimaryImageAspectRatio,UserData,OriginalTitle,SortName,ChildCount,RecursiveItemCount";

const GRID_FIELDS =
  "Genres,ProductionYear,PremiereDate,CommunityRating,OfficialRating,RunTimeTicks,ParentId,PrimaryImageAspectRatio,UserData,OriginalTitle,SortName,ChildCount,RecursiveItemCount";

const LANG_ALIASES: Record<string, string[]> = {
  chi: ["chi", "zho", "chs", "cht", "zh", "zh-cn", "zh-hans", "zh-tw", "zh-hant", "cn"],
  zho: ["chi", "zho", "chs", "cht", "zh", "zh-cn", "zh-hans", "zh-tw", "zh-hant", "cn"],
  chs: ["chs", "chi", "zho", "zh-cn", "zh-hans", "zh"],
  cht: ["cht", "chi", "zho", "zh-tw", "zh-hant", "zh-hk"],
  zh: ["zh", "chi", "zho", "chs", "cht", "zh-cn", "zh-hans"],
  jpn: ["jpn", "ja", "jp"],
  ja: ["jpn", "ja", "jp"],
  eng: ["eng", "en", "en-us", "en-gb"],
  en: ["eng", "en", "en-us", "en-gb"],
};

const LANG_TITLE_PATTERNS: Record<string, RegExp> = {
  chs: /(简|简体|chs|zh-cn|zh-hans|\bsc\b)/i,
  cht: /(繁|繁体|cht|zh-tw|zh-hant|zh-hk|\btc\b)/i,
  chi: /(简|繁|中文|中字|国语|双语|chs|cht|chinese|\bsc\b|\btc\b)/i,
  zho: /(简|繁|中文|中字|国语|双语|chs|cht|chinese|\bsc\b|\btc\b)/i,
  zh: /(简|繁|中文|中字|国语|双语|chs|cht|chinese|\bsc\b|\btc\b)/i,
  jpn: /(日语|日文|日字|japanese|\bjpn\b)/i,
  ja: /(日语|日文|日字|japanese|\bjpn\b)/i,
  eng: /(英语|英文|英字|english|\beng\b)/i,
  en: /(英语|英文|英字|english|\beng\b)/i,
};

function matchesPreferredLanguage(stream: MediaStream, pref: string): boolean {
  const accepted = new Set(LANG_ALIASES[pref] || [pref]);
  const lang = (stream.Language || "").trim().toLowerCase();
  if (lang && lang !== "und") {
    if (accepted.has(lang) || lang.startsWith(`${pref}-`)) {
      // 当用户明确细分了 chs / cht，而轨道只标了笼统的 chi/zho/zh 时，结合标题进一步区分简繁
      if ((pref === "chs" || pref === "cht") && (lang === "chi" || lang === "zho" || lang === "zh")) {
        const title = `${stream.DisplayTitle || ""} ${stream.Title || ""}`.trim();
        const opposite = pref === "chs" ? LANG_TITLE_PATTERNS.cht : LANG_TITLE_PATTERNS.chs;
        if (title && opposite.test(title) && !LANG_TITLE_PATTERNS[pref].test(title)) {
          return false;
        }
      }
      return true;
    }
    return false;
  }
  // 轨道未标注 Language（或为 und）时，按轨道标题识别常见字幕组命名
  const titlePattern = LANG_TITLE_PATTERNS[pref];
  if (!titlePattern) return false;
  const label = `${stream.DisplayTitle || ""} ${stream.Title || ""}`.trim();
  return Boolean(label && titlePattern.test(label));
}

export function pickPreferredMediaStream(
  streams: MediaStream[],
  preferredLangCsv?: string
): MediaStream | undefined {
  if (!streams.length || !preferredLangCsv?.trim()) return undefined;
  const prefs = preferredLangCsv
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const pref of prefs) {
    const matched = streams.find((s) => matchesPreferredLanguage(s, pref));
    if (matched) return matched;
  }
  return undefined;
}

export function isGraphicalSubtitleCodec(codec?: string): boolean {
  return /^(pgs|pgssub|dvdsub|dvbsub|vobsub|hdmv_pgs_subtitle|dvd_subtitle)$/i.test(
    (codec || "").trim()
  );
}

/**
 * 统一自动选取字幕规则：
 * 1. 按 preferredLangCsv 优先级匹配（同语言内优先：非 Forced 全量字幕 > 文本字幕 > 默认轨 > 外挂轨）；
 * 2. 若无语言匹配，回退至标记了 IsDefault 的非图形文本字幕；
 * 3. 再回退至未标记语言（或 und）的外挂文本字幕（如用户手动放置的同名 .srt/.ass）；
 * 4. 不盲目兜底非目标语言的外语轨道或外语 PGS 图形字幕，避免无意义触发服务端烧录转码。
 */
export function resolveDefaultSubtitleStream(
  subStreams: MediaStream[],
  preferredLangCsv?: string
): MediaStream | undefined {
  if (!subStreams.length) return undefined;

  const prefs = (preferredLangCsv || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  for (const pref of prefs) {
    const candidates = subStreams.filter((s) => matchesPreferredLanguage(s, pref));
    if (candidates.length > 0) {
      return [...candidates].sort((a, b) => {
        const forcedDiff = Number(Boolean(a.IsForced)) - Number(Boolean(b.IsForced));
        if (forcedDiff !== 0) return forcedDiff;
        const graphDiff =
          Number(isGraphicalSubtitleCodec(a.Codec)) - Number(isGraphicalSubtitleCodec(b.Codec));
        if (graphDiff !== 0) return graphDiff;
        const defDiff = Number(Boolean(b.IsDefault)) - Number(Boolean(a.IsDefault));
        if (defDiff !== 0) return defDiff;
        const extDiff = Number(Boolean(b.IsExternal)) - Number(Boolean(a.IsExternal));
        if (extDiff !== 0) return extDiff;
        return a.Index - b.Index;
      })[0];
    }
  }

  const defaultText =
    subStreams.find(
      (s) => s.IsDefault && !s.IsForced && !isGraphicalSubtitleCodec(s.Codec)
    ) || subStreams.find((s) => s.IsDefault && !isGraphicalSubtitleCodec(s.Codec));
  if (defaultText) return defaultText;

  const untaggedExternalText = subStreams.find((s) => {
    const lang = (s.Language || "").trim().toLowerCase();
    return (!lang || lang === "und") && s.IsExternal && !isGraphicalSubtitleCodec(s.Codec);
  });
  return untaggedExternalText;
}

function getLocalProxyBase(proxyPort: number, account: ServerAccount): string | null {
  const capability = getRuntimeProxyCapability();
  if (proxyPort <= 0 || !capability) return null;
  return `http://127.0.0.1:${proxyPort}/proxy/${encodeURIComponent(capability)}/${encodeURIComponent(account.id)}`;
}

export async function getLibraries(account: ServerAccount): Promise<MediaItem[]> {
  if (account.serverType === "demo") {
    return DEMO_LIBRARIES;
  }
  const res = await backendApiRequest<ItemsResult>(
    account.id,
    "GET",
    `/Users/${account.userId}/Views`
  );
  return res?.Items || [];
}

export async function getResumeItems(account: ServerAccount, limit = 12): Promise<MediaItem[]> {
  if (account.serverType === "demo") {
    return DEMO_ITEMS.filter((i) => (i.UserData?.PlaybackPositionTicks || 0) > 0);
  }
  const res = await backendApiRequest<ItemsResult>(
    account.id,
    "GET",
    `/Users/${account.userId}/Items/Resume`,
    {
      Limit: String(limit),
      Recursive: "true",
      Fields: LIST_FIELDS,
      ImageTypeLimit: "1",
      EnableImageTypes: "Primary,Backdrop,Thumb",
      MediaTypes: "Video",
    }
  );
  return res?.Items || [];
}

export async function getNextUpItems(account: ServerAccount, limit = 12): Promise<MediaItem[]> {
  if (account.serverType === "demo") {
    return DEMO_ITEMS.filter((i) => i.Type === "Episode");
  }
  try {
    const res = await backendApiRequest<ItemsResult>(account.id, "GET", `/Shows/NextUp`, {
      UserId: account.userId,
      Limit: String(limit),
      Fields: LIST_FIELDS,
      EnableImageTypes: "Primary,Backdrop,Thumb",
    });
    return res?.Items || [];
  } catch {
    return [];
  }
}

export async function getLatestMedia(
  account: ServerAccount,
  parentId: string,
  limit = 16
): Promise<MediaItem[]> {
  if (account.serverType === "demo") {
    return queryDemoItems({ parentId }).Items.slice(0, limit);
  }
  const res = await backendApiRequest<MediaItem[]>(
    account.id,
    "GET",
    `/Users/${account.userId}/Items/Latest`,
    {
      ParentId: parentId,
      Limit: String(limit),
      Fields: LIST_FIELDS,
      ImageTypeLimit: "1",
      EnableImageTypes: "Primary,Backdrop,Thumb",
    }
  );
  return Array.isArray(res) ? res : [];
}

export async function getItems(
  account: ServerAccount,
  params: {
    parentId?: string;
    includeItemTypes?: string;
    recursive?: boolean;
    sortBy?: string;
    sortOrder?: "Ascending" | "Descending";
    filters?: string; // e.g. IsFavorite, IsPlayed, IsUnplayed
    genres?: string;
    years?: string;
    searchTerm?: string;
    personIds?: string;
    albumIds?: string;
    startIndex?: number;
    limit?: number;
  }
): Promise<ItemsResult> {
  if (account.serverType === "demo") {
    let result = queryDemoItems({
      parentId: params.parentId || params.albumIds,
      includeItemTypes: params.includeItemTypes,
      searchTerm: params.searchTerm,
      isFavorite: params.filters?.includes("IsFavorite"),
      personId: params.personIds,
    });
    if (params.filters?.includes("IsPlayed")) {
      result.Items = result.Items.filter((i) => i.UserData?.Played);
    } else if (params.filters?.includes("IsUnplayed")) {
      result.Items = result.Items.filter((i) => !i.UserData?.Played);
    }
    // queryDemoItems 返回的 TotalRecordCount 是「未按播放状态过滤」时的总数，
    // 上面 IsPlayed/IsUnplayed 会让它偏大，进而把「已显示 N / total」和加载更多判断带错，
    // 这里以过滤后的真实条数为准（演示数据不分页，一次给全）
    const totalCount = result.Items.length;
    if (params.startIndex !== undefined || params.limit !== undefined) {
      const start = Math.max(0, params.startIndex ?? 0);
      const end = params.limit !== undefined ? start + params.limit : undefined;
      result = {
        ...result,
        Items: result.Items.slice(start, end),
        TotalRecordCount: totalCount,
      };
    }
    return result;
  }

  const query: Record<string, string> = {
    Fields: params.searchTerm ? LIST_FIELDS : GRID_FIELDS,
    Recursive: params.recursive !== false ? "true" : "false",
    EnableImageTypes: "Primary,Backdrop,Thumb,Banner",
    ImageTypeLimit: "1",
  };
  if (params.parentId) query.ParentId = params.parentId;
  if (params.includeItemTypes) query.IncludeItemTypes = params.includeItemTypes;
  if (params.sortBy) query.SortBy = params.sortBy;
  if (params.sortOrder) query.SortOrder = params.sortOrder;
  if (params.filters) query.Filters = params.filters;
  if (params.genres) query.Genres = params.genres;
  if (params.years) query.Years = params.years;
  if (params.searchTerm) query.SearchTerm = params.searchTerm;
  if (params.personIds) query.PersonIds = params.personIds;
  if (params.albumIds) query.AlbumIds = params.albumIds;
  if (params.startIndex !== undefined) query.StartIndex = String(params.startIndex);
  if (params.limit !== undefined) query.Limit = String(params.limit);

  const res = await backendApiRequest<ItemsResult>(
    account.id,
    "GET",
    `/Users/${account.userId}/Items`,
    query
  );
  return res || { Items: [], TotalRecordCount: 0 };
}

export async function getItemDetail(account: ServerAccount, itemId: string): Promise<MediaItem> {
  if (account.serverType === "demo") {
    const found =
      DEMO_ITEMS.find((i) => i.Id === itemId) || DEMO_LIBRARIES.find((i) => i.Id === itemId);
    if (found) return { ...found };
    return getDemoPerson(itemId);
  }
  return backendApiRequest<MediaItem>(
    account.id,
    "GET",
    `/Users/${account.userId}/Items/${itemId}`
  );
}

export async function getSeasons(account: ServerAccount, seriesId: string): Promise<MediaItem[]> {
  if (account.serverType === "demo") {
    return DEMO_ITEMS.filter((i) => i.Type === "Season" && i.SeriesId === seriesId);
  }
  try {
    const res = await backendApiRequest<ItemsResult>(
      account.id,
      "GET",
      `/Shows/${seriesId}/Seasons`,
      {
        UserId: account.userId,
        Fields: GRID_FIELDS,
      }
    );
    return res?.Items || [];
  } catch {
    const fallback = await getItems(account, {
      parentId: seriesId,
      includeItemTypes: "Season",
      recursive: false,
      sortBy: "SortName",
      sortOrder: "Ascending",
    });
    return fallback.Items;
  }
}

export async function getEpisodes(
  account: ServerAccount,
  seriesId: string,
  seasonId?: string
): Promise<MediaItem[]> {
  if (account.serverType === "demo") {
    return DEMO_ITEMS.filter(
      (i) =>
        i.Type === "Episode" &&
        i.SeriesId === seriesId &&
        (!seasonId || i.SeasonId === seasonId)
    );
  }
  const query: Record<string, string> = {
    UserId: account.userId,
    Fields: LIST_FIELDS,
  };
  if (seasonId) query.SeasonId = seasonId;

  try {
    const res = await backendApiRequest<ItemsResult>(
      account.id,
      "GET",
      `/Shows/${seriesId}/Episodes`,
      query
    );
    return res?.Items || [];
  } catch {
    const fallback = await getItems(account, {
      parentId: seasonId || seriesId,
      includeItemTypes: "Episode",
      recursive: true,
      sortBy: "IndexNumber",
      sortOrder: "Ascending",
    });
    return fallback.Items;
  }
}

export async function getSimilarItems(
  account: ServerAccount,
  itemId: string,
  limit = 12
): Promise<MediaItem[]> {
  if (account.serverType === "demo") {
    return DEMO_ITEMS.filter(
      (i) => i.Id !== itemId && (i.Type === "Movie" || i.Type === "Series")
    ).slice(0, limit);
  }
  try {
    const res = await backendApiRequest<ItemsResult>(
      account.id,
      "GET",
      `/Items/${itemId}/Similar`,
      {
        UserId: account.userId,
        Limit: String(limit),
        Fields: "PrimaryImageAspectRatio,ProductionYear,CommunityRating,UserData",
      }
    );
    return res?.Items || [];
  } catch {
    return [];
  }
}

export async function getPlaybackInfo(
  account: ServerAccount,
  itemId: string,
  options?: {
    mediaSourceId?: string;
    audioStreamIndex?: number;
    subtitleStreamIndex?: number;
    maxStreamingBitrate?: number | null;
  }
): Promise<{ MediaSources: MediaSource[]; PlaySessionId?: string }> {
  if (account.serverType === "demo") {
    const item = DEMO_ITEMS.find((i) => i.Id === itemId);
    return {
      MediaSources: item?.MediaSources || [],
      PlaySessionId: "demo-play-session",
    };
  }
  const query: Record<string, string> = {
    UserId: account.userId,
  };
  if (options?.mediaSourceId) {
    query.MediaSourceId = options.mediaSourceId;
  }
  if (options?.audioStreamIndex !== undefined) {
    query.AudioStreamIndex = String(options.audioStreamIndex);
  }
  if (options?.subtitleStreamIndex !== undefined) {
    query.SubtitleStreamIndex = String(options.subtitleStreamIndex);
  }
  if (options?.maxStreamingBitrate) {
    query.MaxStreamingBitrate = String(options.maxStreamingBitrate);
  }

  return backendApiRequest(
    account.id,
    "POST",
    `/Items/${itemId}/PlaybackInfo`,
    query,
    {
      DeviceProfile: {
        MaxStreamingBitrate: options?.maxStreamingBitrate || 120_000_000,
        DirectPlayProfiles: [
          { Container: "mp4,m4v,webm,mkv,mov", Type: "Video" },
          { Container: "mp3,flac,aac,m4a,ogg,wav,opus", Type: "Audio" },
        ],
        SubtitleProfiles: [
          { Format: "vtt", Method: "External" },
          { Format: "ass", Method: "External" },
          { Format: "ssa", Method: "External" },
          { Format: "srt", Method: "External" },
          { Format: "subrip", Method: "External" },
        ],
        TranscodingProfiles: [
          {
            Container: "ts",
            Type: "Video",
            AudioCodec: "aac",
            VideoCodec: "h264",
            Context: "Streaming",
            Protocol: "hls",
          },
        ],
      },
    }
  );
}

export function buildImageUrl(
  account: ServerAccount,
  proxyPort: number,
  item: MediaItem | string,
  imageType: "Primary" | "Backdrop" | "Thumb" | "Logo" = "Primary",
  maxWidth = 480,
  imageTag?: string
): string | null {
  if (typeof item !== "string" && item.demoPosterGradient) {
    return item.demoPosterGradient;
  }
  if (account.serverType === "demo") {
    return null;
  }

  let itemId = typeof item === "string" ? item : item.Id;
  let tag: string | undefined = typeof item === "string" ? imageTag : undefined;

  if (typeof item !== "string") {
    if (imageType === "Primary") {
      if (item.ImageTags?.Primary) {
        tag = item.ImageTags.Primary;
      } else if (item.AlbumId && item.AlbumPrimaryImageTag) {
        itemId = item.AlbumId;
        tag = item.AlbumPrimaryImageTag;
      } else if (item.SeriesId && item.SeriesPrimaryImageTag && item.Type === "Season") {
        itemId = item.SeriesId;
        tag = item.SeriesPrimaryImageTag;
      } else {
        return null;
      }
    } else if (imageType === "Backdrop") {
      if (item.BackdropImageTags?.length) {
        tag = item.BackdropImageTags[0];
      } else if (item.ParentBackdropItemId && item.ParentBackdropImageTags?.length) {
        itemId = item.ParentBackdropItemId;
        tag = item.ParentBackdropImageTags[0];
      } else {
        return null;
      }
    }
  }

  const params = new URLSearchParams({
    maxWidth: String(maxWidth),
    quality: "90",
  });
  if (tag) params.set("tag", tag);

  const proxyBase = getLocalProxyBase(proxyPort, account);
  if (proxyBase) {
    return `${proxyBase}/Items/${itemId}/Images/${imageType}?${params.toString()}`;
  }
  params.set("api_key", account.accessToken);
  return `${account.serverUrl}/Items/${itemId}/Images/${imageType}?${params.toString()}`;
}

export function buildVideoStreamUrls(params: {
  account: ServerAccount;
  proxyPort: number;
  item: MediaItem;
  mediaSource?: MediaSource;
  playSessionId?: string;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  burnInSubtitle?: boolean;
  forceTranscodeHls?: boolean;
  maxBitrate?: number | null;
}): {
  webDirectUrl: string;
  webHlsUrl: string;
  externalDirectUrl: string;
} {
  const {
    account,
    proxyPort,
    item,
    mediaSource,
    playSessionId,
    audioStreamIndex,
    subtitleStreamIndex,
    burnInSubtitle,
    maxBitrate,
  } = params;

  if (account.serverType === "demo") {
    return {
      webDirectUrl: "demo://canvas-video",
      webHlsUrl: "demo://canvas-video",
      externalDirectUrl: "demo://canvas-video",
    };
  }

  const msId = mediaSource?.Id || item.Id;
  const rawContainer = mediaSource?.Container?.split(",")[0]?.trim().toLowerCase() || "mp4";
  const container = rawContainer === "matroska" ? "mkv" : rawContainer;
  const proxyBase = getLocalProxyBase(proxyPort, account);
  const basePrefix = proxyBase || account.serverUrl.replace(/\/+$/, "");

  const directParams = new URLSearchParams({
    Static: "true",
    MediaSourceId: msId,
  });
  if (!proxyBase) directParams.set("api_key", account.accessToken);
  const webDirectUrl = `${basePrefix}/Videos/${item.Id}/stream.${container}?${directParams.toString()}`;

  const extDirectParams = new URLSearchParams({
    Static: "true",
    MediaSourceId: msId,
  });
  const externalDirectUrl = proxyBase
    ? webDirectUrl
    : `${account.serverUrl.replace(/\/+$/, "")}/Videos/${item.Id}/stream.${container}?${extDirectParams.toString()}`;

  // HLS master.m3u8 transcoding URL (handles HEVC/TrueHD/MKV/PGS incompatibilities in WebView2!)
  let webHlsUrl: string;
  // Some servers return a TranscodingUrl whose negotiated codec is not
  // actually decodable by WebView2/hls.js. In that case, let callers bypass
  // the server's URL and request an explicit H.264/AAC HLS stream below.
  const needsCanonicalHls = params.forceTranscodeHls;
  if (mediaSource?.TranscodingUrl && !needsCanonicalHls) {
    const parsedTranscodingUrl = new URL(mediaSource.TranscodingUrl, account.serverUrl);
    for (const key of [...parsedTranscodingUrl.searchParams.keys()]) {
      const name = key.toLowerCase();
      if (
        ["api_key", "apikey", "token", "x-emby-token", "x-mediabrowser-token", "access_token", "authorization"].includes(name) ||
        name === "mediasourceid" ||
        name === "playsessionid" ||
        (audioStreamIndex !== undefined && name === "audiostreamindex") ||
        (subtitleStreamIndex !== undefined && name === "subtitlestreamindex")
      ) {
        parsedTranscodingUrl.searchParams.delete(key);
      }
    }
    parsedTranscodingUrl.searchParams.set("MediaSourceId", msId);
    if (playSessionId) parsedTranscodingUrl.searchParams.set("PlaySessionId", playSessionId);
    if (audioStreamIndex !== undefined) {
      parsedTranscodingUrl.searchParams.set("AudioStreamIndex", String(audioStreamIndex));
    }
    if (subtitleStreamIndex !== undefined) {
      parsedTranscodingUrl.searchParams.set("SubtitleStreamIndex", String(subtitleStreamIndex));
      if (burnInSubtitle) {
        parsedTranscodingUrl.searchParams.set("SubtitleMethod", "Encode");
      }
    }
    // 只使用返回地址的路径和参数，始终由当前账号或本地代理决定请求目标。
    const serverPath = new URL(account.serverUrl).pathname.replace(/\/+$/, "");
    let path = parsedTranscodingUrl.pathname;
    if (serverPath && path.startsWith(`${serverPath}/`)) path = path.slice(serverPath.length);
    path = path.replace(/^\/(emby|jellyfin)\//i, "/");
    if (!proxyBase) parsedTranscodingUrl.searchParams.set("api_key", account.accessToken);
    webHlsUrl = `${basePrefix}${path}${parsedTranscodingUrl.search}`;
  } else {
    const hlsParams = new URLSearchParams({
      MediaSourceId: msId,
      DeviceId: "tsukimi-windows",
      PlaySessionId: playSessionId || `tsukimi-${Date.now()}`,
      VideoCodec: "h264",
      AudioCodec: "aac",
      MaxAudioChannels: "2",
      MaxVideoBitDepth: "8",
      SegmentContainer: "ts",
      MinSegments: "1",
      BreakOnNonKeyFrames: "true",
    });
    if (params.forceTranscodeHls || burnInSubtitle) {
      hlsParams.set("AllowVideoStreamCopy", "false");
      hlsParams.set("EnableAutoStreamCopy", "false");
    }
    if (!proxyBase) hlsParams.set("api_key", account.accessToken);
    if (audioStreamIndex !== undefined) {
      hlsParams.set("AudioStreamIndex", String(audioStreamIndex));
    }
    if (subtitleStreamIndex !== undefined) {
      hlsParams.set("SubtitleStreamIndex", String(subtitleStreamIndex));
      if (burnInSubtitle) {
        hlsParams.set("SubtitleMethod", "Encode");
      }
    }
    if (maxBitrate) {
      hlsParams.set("VideoBitrate", String(maxBitrate));
    }
    webHlsUrl = `${basePrefix}/Videos/${item.Id}/master.m3u8?${hlsParams.toString()}`;
  }

  return { webDirectUrl, webHlsUrl, externalDirectUrl };
}

export function isMatroskaOrWebmContainer(container?: string): boolean {
  if (!container) return false;
  return container
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .some((part) => part === "mkv" || part === "matroska" || part === "webm");
}

export function buildSubtitleVttUrl(
  account: ServerAccount,
  proxyPort: number,
  itemId: string,
  mediaSourceId: string,
  streamIndex: number,
  forExternalPlayer = false
): string {
  if (account.serverType === "demo") return "";
  if (forExternalPlayer) {
    const proxyBase = getLocalProxyBase(proxyPort, account);
    const basePrefix = proxyBase || account.serverUrl.replace(/\/+$/, "");
    return `${basePrefix}/Videos/${itemId}/${mediaSourceId}/Subtitles/${streamIndex}/0/Stream.ass`;
  }
  const proxyBase = getLocalProxyBase(proxyPort, account);
  const basePrefix = proxyBase || account.serverUrl.replace(/\/+$/, "");
  const params = new URLSearchParams();
  if (!proxyBase) params.set("api_key", account.accessToken);
  return `${basePrefix}/Videos/${itemId}/${mediaSourceId}/Subtitles/${streamIndex}/0/Stream.vtt${params.size ? `?${params.toString()}` : ""}`;
}

export type SubtitleFetchResult =
  | { kind: "text"; content: string; formatHint: "ass" | "srt" | "vtt" }
  | { kind: "burnInRequired"; reason: string }
  | { kind: "skipped" };

const SENSITIVE_QUERY_KEYS = new Set([
  "api_key",
  "apikey",
  "token",
  "x-emby-token",
  "x-mediabrowser-token",
  "access_token",
  "authorization",
]);

function inferSubtitleFormat(pathOrCodec?: string): "ass" | "srt" | "vtt" {
  const lower = (pathOrCodec || "").trim().toLowerCase();
  if (lower.endsWith(".ass") || lower.endsWith(".ssa") || lower === "ass" || lower === "ssa") {
    return "ass";
  }
  if (lower.endsWith(".srt") || lower === "srt" || lower === "subrip") {
    return "srt";
  }
  return "vtt";
}

export async function fetchSubtitleContent(params: {
  account: ServerAccount;
  itemId: string;
  mediaSourceId: string;
  streamIndex: number;
  stream?: MediaStream;
}): Promise<SubtitleFetchResult> {
  const { account, itemId, mediaSourceId, streamIndex, stream } = params;
  if (account.serverType === "demo" || !isTauriEnv()) {
    return { kind: "skipped" };
  }

  type Candidate = {
    endpoint: string;
    query?: Record<string, string>;
    formatHint: "ass" | "srt" | "vtt";
  };
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  const addCandidate = (
    endpoint: string,
    formatHint: "ass" | "srt" | "vtt",
    query?: Record<string, string>
  ) => {
    const clean = endpoint.replace(/^\/+/, "");
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    candidates.push({ endpoint: `/${clean}`, query, formatHint });
  };

  if (stream?.DeliveryUrl) {
    try {
      const parsed = new URL(stream.DeliveryUrl, account.serverUrl);
      const serverPath = new URL(account.serverUrl).pathname.replace(/\/+$/, "");
      let path = parsed.pathname;
      if (serverPath && path.startsWith(`${serverPath}/`)) {
        path = path.slice(serverPath.length);
      }
      path = path.replace(/^\/(emby|jellyfin)\//i, "/");
      if (/\/subtitles\//i.test(path) && !path.includes("..") && !path.includes("\\")) {
        const query: Record<string, string> = {};
        for (const [k, v] of parsed.searchParams.entries()) {
          if (!SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) {
            query[k] = v;
          }
        }
        addCandidate(
          path,
          inferSubtitleFormat(path),
          Object.keys(query).length > 0 ? query : undefined
        );
      }
    } catch {
      // Ignore malformed DeliveryUrl and fall back to canonical routes.
    }
  }

  const codec = (stream?.Codec || "").trim().toLowerCase();
  const baseWithTicks = `/Videos/${itemId}/${mediaSourceId}/Subtitles/${streamIndex}/0`;
  const baseNoTicks = `/Videos/${itemId}/${mediaSourceId}/Subtitles/${streamIndex}`;

  if (codec === "ass" || codec === "ssa") {
    addCandidate(`${baseWithTicks}/Stream.ass`, "ass");
    addCandidate(`${baseWithTicks}/Stream.vtt`, "vtt");
    addCandidate(`${baseNoTicks}/Stream.ass`, "ass");
  } else if (codec === "srt" || codec === "subrip") {
    addCandidate(`${baseWithTicks}/Stream.srt`, "srt");
    addCandidate(`${baseWithTicks}/Stream.vtt`, "vtt");
    addCandidate(`${baseNoTicks}/Stream.srt`, "srt");
  } else {
    addCandidate(`${baseWithTicks}/Stream.vtt`, "vtt");
    addCandidate(`${baseWithTicks}/Stream.srt`, "srt");
    addCandidate(`${baseWithTicks}/Stream.ass`, "ass");
  }

  let lastError = "";
  for (const cand of candidates) {
    try {
      const raw = await backendApiRequest<unknown>(
        account.id,
        "GET",
        cand.endpoint,
        cand.query
      );
      if (typeof raw === "string" && raw.trim().length > 0) {
        return { kind: "text", content: raw, formatHint: cand.formatHint };
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    kind: "burnInRequired",
    reason: lastError || "服务器未返回可解析的外挂字幕内容",
  };
}

export async function buildAudioStreamUrl(
  account: ServerAccount,
  proxyPort: number,
  track: MediaItem
): Promise<string> {
  if (account.serverType === "demo") {
    return getDemoAudioDataUri(track.demoAudioFreq || 261.63);
  }
  const proxyBase = getLocalProxyBase(proxyPort, account);
  const basePrefix = proxyBase || account.serverUrl.replace(/\/+$/, "");
  const params = new URLSearchParams({
    UserId: account.userId,
    DeviceId: "tsukimi-windows-audio",
    MaxStreamingBitrate: "140000000",
    Container: "opus,webm|opus,mp3,aac,m4a|aac,flac,webma,webm|webma,wav,ogg",
    TranscodingContainer: "mp3",
    TranscodingProtocol: "http",
    AudioCodec: "mp3",
  });
  if (!proxyBase) params.set("api_key", account.accessToken);
  return `${basePrefix}/Audio/${track.Id}/universal?${params.toString()}`;
}

export async function getAudioLyrics(
  account: ServerAccount,
  itemId: string
): Promise<LyricLine[]> {
  if (account.serverType === "demo") {
    return DEMO_LYRICS;
  }
  try {
    const res = await backendApiRequest<{ Lyrics?: LyricLine[] }>(
      account.id,
      "GET",
      `/Audio/${itemId}/Lyrics`
    );
    return res?.Lyrics || [];
  } catch {
    return [];
  }
}

export async function toggleFavorite(
  account: ServerAccount,
  itemId: string,
  makeFavorite: boolean
): Promise<void> {
  if (account.serverType === "demo") {
    const target = DEMO_ITEMS.find((i) => i.Id === itemId);
    if (target) {
      target.UserData = { ...target.UserData, IsFavorite: makeFavorite };
    }
    return;
  }
  await backendApiRequest(
    account.id,
    makeFavorite ? "POST" : "DELETE",
    `/Users/${account.userId}/FavoriteItems/${itemId}`
  );
}

export async function togglePlayed(
  account: ServerAccount,
  itemId: string,
  makePlayed: boolean
): Promise<void> {
  if (account.serverType === "demo") {
    const target = DEMO_ITEMS.find((i) => i.Id === itemId);
    if (target) {
      target.UserData = {
        ...target.UserData,
        Played: makePlayed,
        PlaybackPositionTicks: makePlayed ? 0 : target.UserData?.PlaybackPositionTicks,
      };
    }
    return;
  }
  await backendApiRequest(
    account.id,
    makePlayed ? "POST" : "DELETE",
    `/Users/${account.userId}/PlayedItems/${itemId}`
  );
}

export async function reportPlaybackProgress(
  account: ServerAccount,
  stage: "start" | "progress" | "stop",
  payload: {
    itemId: string;
    mediaSourceId?: string;
    playSessionId?: string;
    positionSec: number;
    isPaused?: boolean;
    playMethod?: "DirectPlay" | "Transcode";
  }
): Promise<void> {
  const ticks = Math.max(0, Math.floor(payload.positionSec * 10_000_000));
  if (account.serverType === "demo") {
    const target = DEMO_ITEMS.find((i) => i.Id === payload.itemId);
    if (target) {
      target.UserData = {
        ...target.UserData,
        PlaybackPositionTicks: ticks,
      };
    }
    return;
  }
  const ep =
    stage === "start"
      ? "/Sessions/Playing"
      : stage === "progress"
        ? "/Sessions/Playing/Progress"
        : "/Sessions/Playing/Stopped";
  try {
    await backendApiRequest(account.id, "POST", ep, undefined, {
      ItemId: payload.itemId,
      MediaSourceId: payload.mediaSourceId,
      PlaySessionId: payload.playSessionId,
      PositionTicks: ticks,
      IsPaused: Boolean(payload.isPaused),
      CanSeek: true,
      PlayMethod: payload.playMethod || "DirectPlay",
    });
  } catch {
    // Non-fatal telemetry
  }
}

/* Metadata, Scraping & Server Admin APIs */
export async function updateItemMetadata(
  account: ServerAccount,
  item: MediaItem,
  updates: Partial<MediaItem>
): Promise<void> {
  if (account.serverType === "demo") {
    const target = DEMO_ITEMS.find((i) => i.Id === item.Id);
    if (target) Object.assign(target, updates);
    return;
  }
  // Fetch full server item payload first so required fields on POST /Items/{id} are preserved
  const rawFull = await backendApiRequest<Record<string, unknown>>(
    account.id,
    "GET",
    `/Users/${account.userId}/Items/${item.Id}`
  );
  const merged = {
    ...rawFull,
    Name: updates.Name ?? rawFull.Name,
    OriginalTitle: updates.OriginalTitle ?? rawFull.OriginalTitle,
    SortName: updates.SortName ?? rawFull.SortName,
    ForcedSortName: updates.SortName ?? rawFull.ForcedSortName,
    Overview: updates.Overview ?? rawFull.Overview,
    CommunityRating: updates.CommunityRating ?? rawFull.CommunityRating,
    OfficialRating: updates.OfficialRating ?? rawFull.OfficialRating,
    ProductionYear: updates.ProductionYear ?? rawFull.ProductionYear,
    PremiereDate: updates.PremiereDate ?? rawFull.PremiereDate,
    Genres: updates.Genres ?? rawFull.Genres ?? [],
    Tags: updates.Tags ?? rawFull.Tags ?? [],
    LockData: updates.LockData ?? rawFull.LockData ?? false,
  };
  await backendApiRequest(account.id, "POST", `/Items/${item.Id}`, undefined, merged);
}

export async function refreshItemMetadata(
  account: ServerAccount,
  itemId: string,
  replaceAllMetadata: boolean,
  replaceAllImages: boolean
): Promise<void> {
  if (account.serverType === "demo") return;
  await backendApiRequest(account.id, "POST", `/Items/${itemId}/Refresh`, {
    Recursive: "true",
    MetadataRefreshMode: replaceAllMetadata ? "FullRefresh" : "Default",
    ImageRefreshMode: replaceAllImages ? "FullRefresh" : "Default",
    ReplaceAllMetadata: String(replaceAllMetadata),
    ReplaceAllImages: String(replaceAllImages),
  });
}

function mapRemoteSearchType(itemType: string): string {
  switch (itemType) {
    case "Movie":
      return "Movie";
    case "Series":
      return "Series";
    case "BoxSet":
      return "BoxSet";
    case "MusicAlbum":
      return "MusicAlbum";
    case "MusicArtist":
      return "MusicArtist";
    case "Person":
      return "Person";
    default:
      return "Movie";
  }
}

export async function remoteIdentifySearch(
  account: ServerAccount,
  item: MediaItem,
  query: { name?: string; year?: number; tmdbId?: string; imdbId?: string }
): Promise<RemoteSearchResult[]> {
  if (account.serverType === "demo") {
    return getDemoRemoteSearch(query.name || item.Name);
  }
  const remoteType = mapRemoteSearchType(item.Type);
  const providerIds: Record<string, string> = {};
  if (query.tmdbId?.trim()) providerIds.Tmdb = query.tmdbId.trim();
  if (query.imdbId?.trim()) providerIds.Imdb = query.imdbId.trim();

  const res = await backendApiRequest<RemoteSearchResult[]>(
    account.id,
    "POST",
    `/Items/RemoteSearch/${remoteType}`,
    undefined,
    {
      ItemId: item.Id,
      SearchInfo: {
        Name: query.name || undefined,
        Year: query.year || undefined,
        ProviderIds: providerIds,
      },
      IncludeDisabledProviders: true,
    }
  );
  return Array.isArray(res) ? res : [];
}

export async function applyRemoteIdentify(
  account: ServerAccount,
  itemId: string,
  result: RemoteSearchResult,
  replaceAllImages = true
): Promise<void> {
  if (account.serverType === "demo") {
    const target = DEMO_ITEMS.find((i) => i.Id === itemId);
    if (target) {
      target.Name = result.Name;
      if (result.ProductionYear) target.ProductionYear = result.ProductionYear;
      if (result.Overview) target.Overview = result.Overview;
    }
    return;
  }
  await backendApiRequest(
    account.id,
    "POST",
    `/Items/RemoteSearch/Apply/${itemId}`,
    { ReplaceAllImages: String(replaceAllImages) },
    result
  );
}

export async function getItemImages(
  account: ServerAccount,
  itemId: string
): Promise<ItemImageInfo[]> {
  if (account.serverType === "demo") {
    return [{ ImageType: "Primary", Width: 1000, Height: 1500 }];
  }
  const res = await backendApiRequest<ItemImageInfo[]>(
    account.id,
    "GET",
    `/Items/${itemId}/Images`
  );
  return Array.isArray(res) ? res : [];
}

export async function getRemoteImages(
  account: ServerAccount,
  item: MediaItem,
  imageType: "Primary" | "Backdrop" | "Logo" | "Thumb" = "Primary"
): Promise<RemoteImageInfo[]> {
  if (account.serverType === "demo") {
    return getDemoRemoteImages(item.Name);
  }
  const res = await backendApiRequest<{ Images?: RemoteImageInfo[] }>(
    account.id,
    "GET",
    `/Items/${item.Id}/RemoteImages`,
    {
      Type: imageType,
      Limit: "24",
      IncludeAllLanguages: "true",
    }
  );
  return res?.Images || [];
}

export async function downloadRemoteImage(
  account: ServerAccount,
  itemId: string,
  imageType: string,
  imageUrl: string
): Promise<void> {
  if (account.serverType === "demo") {
    const target = DEMO_ITEMS.find((i) => i.Id === itemId);
    if (target) target.demoPosterGradient = imageUrl;
    return;
  }
  await backendApiRequest(account.id, "POST", `/Items/${itemId}/RemoteImages/Download`, {
    Type: imageType,
    ImageUrl: imageUrl,
  });
}

export async function uploadLocalItemImage(
  account: ServerAccount,
  itemId: string,
  imageType: string,
  contentType: string,
  dataUrl: string
): Promise<void> {
  if (account.serverType === "demo") {
    const target = DEMO_ITEMS.find((i) => i.Id === itemId);
    if (target) target.demoPosterGradient = dataUrl;
    return;
  }
  await uploadItemImageBase64(account.id, itemId, imageType, contentType, dataUrl);
}

export async function deleteItemImage(
  account: ServerAccount,
  itemId: string,
  imageType: string,
  index?: number
): Promise<void> {
  if (account.serverType === "demo") return;
  const ep =
    index !== undefined
      ? `/Items/${itemId}/Images/${imageType}/${index}`
      : `/Items/${itemId}/Images/${imageType}`;
  await backendApiRequest(account.id, "DELETE", ep);
}

export async function getServerDashboardData(account: ServerAccount): Promise<{
  info: ServerSystemInfo;
  sessions: ServerSession[];
  tasks: ScheduledTask[];
  activities: ActivityLogEntry[];
}> {
  if (account.serverType === "demo") {
    return getDemoDashboard();
  }
  const [info, sessions, tasks, activityRes] = await Promise.all([
    backendApiRequest<ServerSystemInfo>(account.id, "GET", "/System/Info"),
    backendApiRequest<ServerSession[]>(account.id, "GET", "/Sessions").catch(() => []),
    backendApiRequest<ScheduledTask[]>(account.id, "GET", "/ScheduledTasks").catch(() => []),
    backendApiRequest<{ Items?: ActivityLogEntry[] }>(
      account.id,
      "GET",
      "/System/ActivityLog/Entries",
      { Limit: "15" }
    ).catch(() => ({ Items: [] })),
  ]);

  return {
    info,
    sessions: Array.isArray(sessions) ? sessions : [],
    tasks: Array.isArray(tasks) ? tasks : [],
    activities: activityRes?.Items || [],
  };
}

export async function triggerLibraryScan(account: ServerAccount): Promise<void> {
  if (account.serverType === "demo") return;
  await backendApiRequest(account.id, "POST", "/Library/Refresh");
}

export async function triggerScheduledTask(
  account: ServerAccount,
  taskId: string
): Promise<void> {
  if (account.serverType === "demo") return;
  await backendApiRequest(account.id, "POST", `/ScheduledTasks/Running/${taskId}`);
}
