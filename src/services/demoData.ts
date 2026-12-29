import {
  ActivityLogEntry,
  DanmakuComment,
  ItemsResult,
  LyricLine,
  MediaItem,
  RemoteImageInfo,
  RemoteSearchResult,
  ScheduledTask,
  ServerAccount,
  ServerSession,
  ServerSystemInfo,
} from "../types/media";

export function createDemoAccount(): ServerAccount {
  resetDemoItems();
  return {
    id: "demo-tsukimi-server",
    name: "Tsukimi 演示媒体库",
    serverUrl: "demo://local.tsukimi",
    serverType: "demo",
    username: "TsukimiAdmin",
    userId: "demo-user-01",
    accessToken: "demo-token",
    isAdmin: true,
    proxyUrl: null,
    acceptInvalidCerts: false,
    remark: "内置离线演示环境（可体验播放、弹幕、音乐与刮削管理）",
  };
}

function svgPoster(title: string, subtitle: string, c1: string, c2: string, wide = false): string {
  const w = wide ? 960 : 480;
  const h = wide ? 540 : 720;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${c1}" />
        <stop offset="100%" stop-color="${c2}" />
      </linearGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#g)" />
    <circle cx="${w * 0.78}" cy="${h * 0.24}" r="${Math.min(w, h) * 0.16}" fill="rgba(255,255,255,0.12)" />
    <circle cx="${w * 0.83}" cy="${h * 0.21}" r="${Math.min(w, h) * 0.13}" fill="${c1}" opacity="0.55" />
    <text x="${w * 0.08}" y="${h * 0.76}" fill="#ffffff" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-weight="700" font-size="${wide ? 42 : 34}">${title}</text>
    <text x="${w * 0.08}" y="${h * 0.84}" fill="rgba(255,255,255,0.78)" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="${wide ? 22 : 18}">${subtitle}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// Generate the offline demo WAV in a worker so playback startup never blocks the UI thread.
interface DemoAudioWorkerResponse {
  id: number;
  dataUri?: string;
  error?: string;
}

let demoAudioWorker: Worker | null = null;
let nextDemoAudioRequestId = 0;
const pendingDemoAudioRequests = new Map<number, {
  resolve: (dataUri: string) => void;
  reject: (error: Error) => void;
}>();
const cachedDemoWavUrls = new Map<number, Promise<string>>();

function getDemoAudioWorker(): Worker {
  if (demoAudioWorker) return demoAudioWorker;
  const worker = new Worker(new URL("./demoAudio.worker.ts", import.meta.url), { type: "module" });
  worker.addEventListener("message", (event: MessageEvent<DemoAudioWorkerResponse>) => {
    const request = pendingDemoAudioRequests.get(event.data.id);
    if (!request) return;
    pendingDemoAudioRequests.delete(event.data.id);
    if (event.data.dataUri) request.resolve(event.data.dataUri);
    else request.reject(new Error(event.data.error || "生成演示音频失败"));
  });
  worker.addEventListener("error", (event) => {
    const error = new Error(event.message || "演示音频工作线程失败");
    for (const request of pendingDemoAudioRequests.values()) request.reject(error);
    pendingDemoAudioRequests.clear();
    cachedDemoWavUrls.clear();
    demoAudioWorker?.terminate();
    demoAudioWorker = null;
  });
  demoAudioWorker = worker;
  return worker;
}

export function getDemoAudioDataUri(baseFreq = 261.63): Promise<string> {
  const cached = cachedDemoWavUrls.get(baseFreq);
  if (cached) return cached;

  const requestId = ++nextDemoAudioRequestId;
  const result = new Promise<string>((resolve, reject) => {
    pendingDemoAudioRequests.set(requestId, { resolve, reject });
    try {
      getDemoAudioWorker().postMessage({ id: requestId, baseFreq });
    } catch (error) {
      pendingDemoAudioRequests.delete(requestId);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
  cachedDemoWavUrls.set(baseFreq, result);
  void result.catch(() => {
    if (cachedDemoWavUrls.get(baseFreq) === result) cachedDemoWavUrls.delete(baseFreq);
  });
  return result;
}

export const DEMO_LIBRARIES: MediaItem[] = [
  {
    Id: "lib-anime",
    Name: "新番与剧场版",
    Type: "CollectionFolder",
    CollectionType: "tvshows",
    ChildCount: 3,
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("新番与剧场版", "Anime & OVA · 4K HDR", "#312e81", "#6d28d9", true),
  },
  {
    Id: "lib-movies",
    Name: "精选电影库",
    Type: "CollectionFolder",
    CollectionType: "movies",
    ChildCount: 3,
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("精选电影库", "Cinema Remux · Dolby Vision", "#0f172a", "#1d4ed8", true),
  },
  {
    Id: "lib-music",
    Name: "Hi-Res 音乐馆",
    Type: "CollectionFolder",
    CollectionType: "music",
    ChildCount: 2,
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("Hi-Res 音乐馆", "FLAC 24bit / 96kHz", "#134e4a", "#0369a1", true),
  },
];

const INITIAL_DEMO_ITEMS: MediaItem[] = [
  {
    Id: "series-frieren",
    Name: "葬送的芙莉莲",
    OriginalTitle: "葬送のフリーレン",
    SortName: "ZangSongDeFuLiLian",
    Type: "Series",
    ProductionYear: 2023,
    PremiereDate: "2023-09-29T00:00:00.000Z",
    OfficialRating: "PG-13",
    CommunityRating: 9.4,
    Genres: ["奇幻", "冒险", "治愈", "动画"],
    Tags: ["MADHOUSE", "BDRip", "10bit"],
    Studios: [{ Name: "MADHOUSE" }],
    Overview:
      "打倒魔王的勇者一行人在凯旋归来后迎来了各自的余生。作为长寿精灵族的魔法使芙莉莲，在挚友辛美尔离世后，为了“重新了解人类”踏上了重走昔日冒险之路的旅途。",
    ImageTags: { Primary: "1" },
    BackdropImageTags: ["1"],
    demoPosterGradient: svgPoster("葬送的芙莉莲", "Frieren · S1 全28话", "#1e3a8a", "#6366f1"),
    People: [
      { Id: "person-1", Name: "种崎敦美", Role: "芙莉莲", Type: "Actor" },
      { Id: "person-2", Name: "市之濑加那", Role: "菲伦", Type: "Actor" },
      { Id: "person-3", Name: "斋藤圭一郎", Role: "监督", Type: "Director" },
    ],
    UserData: { IsFavorite: true, Played: false, UnplayedItemCount: 2 },
  },
  {
    Id: "season-frieren-1",
    Name: "第 1 季",
    Type: "Season",
    SeriesId: "series-frieren",
    SeriesName: "葬送的芙莉莲",
    IndexNumber: 1,
    ProductionYear: 2023,
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("葬送的芙莉莲", "Season 1", "#1e3a8a", "#6366f1"),
  },
  {
    Id: "ep-frieren-01",
    Name: "冒险的终点",
    Type: "Episode",
    SeriesId: "series-frieren",
    SeriesName: "葬送的芙莉莲",
    SeasonId: "season-frieren-1",
    SeasonName: "第 1 季",
    IndexNumber: 1,
    ParentIndexNumber: 1,
    ProductionYear: 2023,
    CommunityRating: 9.5,
    RunTimeTicks: 1440 * 10_000_000,
    Overview: "历经十年的冒险战胜魔王后，勇者辛美尔、僧侣海塔、战士艾泽与精灵魔法使芙莉莲回到了王都，共同观赏五十年一遇的流星雨。",
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("EP01 · 冒险的终点", "葬送的芙莉莲 · 24:00", "#1e1b4b", "#4f46e5", true),
    UserData: {
      PlaybackPositionTicks: 380 * 10_000_000,
      PlayedPercentage: 26.4,
      Played: false,
      IsFavorite: true,
    },
    MediaSources: [
      {
        Id: "ms-frieren-01",
        Name: "Frieren.S01E01.1080p.BDRip.HEVC.FLAC.mkv",
        Path: "D:\\Media\\Anime\\Frieren\\S01E01.mkv",
        Container: "mkv",
        Size: 1_940_000_000,
        Bitrate: 10_800_000,
        SupportsDirectPlay: true,
        MediaStreams: [
          {
            Index: 0,
            Type: "Video",
            Codec: "hevc",
            DisplayTitle: "1080p HEVC Main 10",
            Width: 1920,
            Height: 1080,
            VideoRange: "SDR",
          },
          {
            Index: 1,
            Type: "Audio",
            Codec: "flac",
            Language: "jpn",
            DisplayTitle: "Japanese FLAC 2.0",
            IsDefault: true,
          },
          {
            Index: 2,
            Type: "Subtitle",
            Codec: "ass",
            Language: "chi",
            DisplayTitle: "简体中文 ASS 特效字幕",
            IsDefault: true,
          },
        ],
      },
    ],
  },
  {
    Id: "ep-frieren-02",
    Name: "并非一定要是魔法",
    Type: "Episode",
    SeriesId: "series-frieren",
    SeriesName: "葬送的芙莉莲",
    SeasonId: "season-frieren-1",
    SeasonName: "第 1 季",
    IndexNumber: 2,
    ParentIndexNumber: 1,
    ProductionYear: 2023,
    CommunityRating: 9.4,
    RunTimeTicks: 1440 * 10_000_000,
    Overview: "芙莉莲受昔日伙伴海塔之托，开始教导孤儿少女菲伦学习魔法，并寻找苍月草。",
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("EP02 · 并非一定要是魔法", "葬送的芙莉莲 · 24:00", "#1e3a8a", "#7c3aed", true),
    UserData: { Played: false },
    MediaSources: [
      {
        Id: "ms-frieren-02",
        Name: "Frieren.S01E02.1080p.BDRip.HEVC.FLAC.mkv",
        Container: "mkv",
        Size: 1_820_000_000,
        Bitrate: 10_100_000,
        SupportsDirectPlay: true,
        MediaStreams: [
          { Index: 0, Type: "Video", Codec: "hevc", DisplayTitle: "1080p HEVC Main 10", Width: 1920, Height: 1080 },
          { Index: 1, Type: "Audio", Codec: "flac", Language: "jpn", DisplayTitle: "Japanese FLAC 2.0", IsDefault: true },
        ],
      },
    ],
  },
  {
    Id: "movie-suzume",
    Name: "铃芽之旅",
    OriginalTitle: "すずめの戸締まり",
    Type: "Movie",
    ProductionYear: 2022,
    PremiereDate: "2022-11-11T00:00:00.000Z",
    OfficialRating: "PG",
    CommunityRating: 8.6,
    RunTimeTicks: 7320 * 10_000_000,
    Genres: ["动画", "奇幻", "冒险"],
    Tags: ["4K", "Dolby Vision", "TrueHD Atmos"],
    Studios: [{ Name: "CoMix Wave Films" }],
    Overview:
      "生活在九州静谧小镇的17岁少女铃芽，邂逅了正在寻找“门”的青年草太。追随他的脚步来到山中废墟后，铃芽推开了一扇古老的白门，由此开启了横跨日本列岛的关门之旅。",
    ImageTags: { Primary: "1" },
    BackdropImageTags: ["1"],
    demoPosterGradient: svgPoster("铃芽之旅", "Suzume · 4K UHD Remux", "#0c4a6e", "#f59e0b"),
    People: [
      { Id: "person-4", Name: "新海诚", Role: "导演 / 编剧", Type: "Director" },
      { Id: "person-5", Name: "原菜乃华", Role: "岩户铃芽", Type: "Actor" },
    ],
    UserData: {
      PlaybackPositionTicks: 1850 * 10_000_000,
      PlayedPercentage: 25.2,
      IsFavorite: true,
      Played: false,
    },
    MediaSources: [
      {
        Id: "ms-suzume",
        Name: "Suzume.2022.2160p.UHD.BluRay.HEVC.TrueHD.7.1.mkv",
        Path: "E:\\Cinema\\Suzume (2022)\\Suzume.2160p.mkv",
        Container: "mkv",
        Size: 48_600_000_000,
        Bitrate: 53_100_000,
        SupportsDirectPlay: true,
        MediaStreams: [
          {
            Index: 0,
            Type: "Video",
            Codec: "hevc",
            DisplayTitle: "4K HEVC Dolby Vision",
            Width: 3840,
            Height: 2160,
            VideoRange: "HDR",
            VideoRangeType: "DOVIWithHDR10",
          },
          {
            Index: 1,
            Type: "Audio",
            Codec: "truehd",
            Language: "jpn",
            DisplayTitle: "Japanese TrueHD Atmos 7.1",
            IsDefault: true,
          },
          {
            Index: 2,
            Type: "Subtitle",
            Codec: "pgssub",
            Language: "chi",
            DisplayTitle: "简体中文 PGS 原盘字幕",
            IsDefault: true,
          },
        ],
      },
    ],
  },
  {
    Id: "movie-blade-runner",
    Name: "银翼杀手 2049",
    OriginalTitle: "Blade Runner 2049",
    Type: "Movie",
    ProductionYear: 2017,
    OfficialRating: "R",
    CommunityRating: 8.8,
    RunTimeTicks: 9840 * 10_000_000,
    Genres: ["科幻", "悬疑", "剧情"],
    Tags: ["4K", "HDR10", "IMAX"],
    Studios: [{ Name: "Warner Bros." }],
    Overview:
      "新一代银翼杀手 K 发现了一个深藏已久、足以颠覆整个人类与复制人社会秩序的秘密，这促使他踏上寻找失踪三十年的前任银翼杀手瑞克·戴克之路。",
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("银翼杀手 2049", "Blade Runner 2049 · 4K HDR", "#1f2937", "#ea580c"),
    UserData: { IsFavorite: false, Played: true },
    MediaSources: [
      {
        Id: "ms-br2049",
        Name: "Blade.Runner.2049.2160p.UHD.mkv",
        Container: "mkv",
        Size: 62_400_000_000,
        Bitrate: 50_700_000,
        SupportsDirectPlay: true,
        MediaStreams: [
          { Index: 0, Type: "Video", Codec: "hevc", DisplayTitle: "4K HEVC HDR10", Width: 3840, Height: 2160, VideoRange: "HDR10" },
          { Index: 1, Type: "Audio", Codec: "truehd", Language: "eng", DisplayTitle: "English TrueHD Atmos 7.1", IsDefault: true },
        ],
      },
    ],
  },
  {
    Id: "movie-interstellar",
    Name: "星际穿越",
    OriginalTitle: "Interstellar",
    Type: "Movie",
    ProductionYear: 2014,
    OfficialRating: "PG-13",
    CommunityRating: 9.4,
    RunTimeTicks: 10140 * 10_000_000,
    Genres: ["科幻", "冒险", "剧情"],
    Tags: ["IMAX", "4K", "DTS-HD MA"],
    Overview: "在不远的未来，地球沙尘暴频发、农作物枯萎，前 NASA 宇航员库珀与科学家团队穿过土星附近的虫洞，前往遥远星系为人类寻找新家园。",
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("星际穿越", "Interstellar · IMAX 4K", "#090d16", "#38bdf8"),
    UserData: { IsFavorite: true, Played: false },
    MediaSources: [
      {
        Id: "ms-interstellar",
        Name: "Interstellar.2014.IMAX.2160p.mkv",
        Container: "mkv",
        Size: 58_100_000_000,
        Bitrate: 45_800_000,
        SupportsDirectPlay: true,
        MediaStreams: [
          { Index: 0, Type: "Video", Codec: "hevc", DisplayTitle: "4K HEVC HDR10", Width: 3840, Height: 2160 },
          { Index: 1, Type: "Audio", Codec: "dts", Language: "eng", DisplayTitle: "English DTS-HD MA 5.1", IsDefault: true },
        ],
      },
    ],
  },
  {
    Id: "boxset-scifi",
    Name: "新海诚与奇幻光影合集",
    Type: "BoxSet",
    ProductionYear: 2023,
    ChildCount: 2,
    Overview: "收录高码率蓝光原盘动画与奇幻冒险佳作。",
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("奇幻光影合集", "BoxSet · 2 部精选作品", "#312e81", "#ec4899"),
  },
  {
    Id: "album-moonlight",
    Name: "月見夜想曲 · Tsukimi Nocturne",
    Type: "MusicAlbum",
    ProductionYear: 2024,
    AlbumArtist: "Evan Call & Tsukimi Ensemble",
    Artists: ["Evan Call & Tsukimi Ensemble"],
    Genres: ["Original Soundtrack", "Ambient", "Orchestral"],
    Overview: "专为静谧夜晚聆听编排的弦乐与钢琴原声精选集。",
    ImageTags: { Primary: "1" },
    demoPosterGradient: svgPoster("月見夜想曲", "Tsukimi Nocturne · Hi-Res", "#1e293b", "#eab308"),
    UserData: { IsFavorite: true },
  },
  {
    Id: "track-01",
    Name: "Beyond the Journey's End (旅途的彼方)",
    Type: "Audio",
    AlbumId: "album-moonlight",
    Album: "月見夜想曲 · Tsukimi Nocturne",
    AlbumArtist: "Evan Call & Tsukimi Ensemble",
    Artists: ["Evan Call"],
    IndexNumber: 1,
    RunTimeTicks: 16 * 10_000_000,
    demoAudioFreq: 261.63,
    demoPosterGradient: svgPoster("月見夜想曲", "Track 01 · FLAC", "#1e293b", "#eab308"),
    UserData: { IsFavorite: true },
  },
  {
    Id: "track-02",
    Name: "Blue Moon Weed (苍月草之庭)",
    Type: "Audio",
    AlbumId: "album-moonlight",
    Album: "月見夜想曲 · Tsukimi Nocturne",
    AlbumArtist: "Evan Call & Tsukimi Ensemble",
    Artists: ["Evan Call"],
    IndexNumber: 2,
    RunTimeTicks: 16 * 10_000_000,
    demoAudioFreq: 329.63,
    demoPosterGradient: svgPoster("苍月草之庭", "Track 02 · FLAC", "#172554", "#38bdf8"),
    UserData: { IsFavorite: false },
  },
  {
    Id: "track-03",
    Name: "Starfall Over Royal Capital (王都流星雨)",
    Type: "Audio",
    AlbumId: "album-moonlight",
    Album: "月見夜想曲 · Tsukimi Nocturne",
    AlbumArtist: "Evan Call & Tsukimi Ensemble",
    Artists: ["Tsukimi Ensemble"],
    IndexNumber: 3,
    RunTimeTicks: 16 * 10_000_000,
    demoAudioFreq: 293.66,
    demoPosterGradient: svgPoster("王都流星雨", "Track 03 · FLAC", "#311042", "#c084fc"),
    UserData: { IsFavorite: true },
  },
];

function cloneDemoItems(): MediaItem[] {
  return INITIAL_DEMO_ITEMS.map((item) => ({
    ...item,
    Genres: item.Genres ? [...item.Genres] : undefined,
    Tags: item.Tags ? [...item.Tags] : undefined,
    ImageTags: item.ImageTags ? { ...item.ImageTags } : undefined,
    BackdropImageTags: item.BackdropImageTags ? [...item.BackdropImageTags] : undefined,
    Artists: item.Artists ? [...item.Artists] : undefined,
    Studios: item.Studios ? item.Studios.map((s) => ({ ...s })) : undefined,
    People: item.People ? item.People.map((p) => ({ ...p })) : undefined,
    MediaSources: item.MediaSources
      ? item.MediaSources.map((ms) => ({
          ...ms,
          MediaStreams: ms.MediaStreams ? ms.MediaStreams.map((st) => ({ ...st })) : undefined,
        }))
      : undefined,
    UserData: item.UserData ? { ...item.UserData } : undefined,
  }));
}

export const DEMO_ITEMS: MediaItem[] = cloneDemoItems();

export function resetDemoItems(): void {
  DEMO_ITEMS.splice(0, DEMO_ITEMS.length, ...cloneDemoItems());
}

export const DEMO_DANMAKU: DanmakuComment[] = [
  { time: 0.6, mode: 5, fontSize: 25, color: 0xfbbf24, text: "Tsukimi for Windows 弹幕引擎已就绪！" },
  { time: 1.2, mode: 1, fontSize: 25, color: 0xffffff, text: "前方高能，画质太顶了！！" },
  { time: 2.0, mode: 1, fontSize: 25, color: 0x7dd3fc, text: "五十年一遇的流星雨啊✨" },
  { time: 3.1, mode: 1, fontSize: 25, color: 0xffffff, text: "辛美尔真的温柔了一辈子" },
  { time: 4.3, mode: 4, fontSize: 24, color: 0x86efac, text: "支持 Emby + Jellyfin 双协议 + MPV 联动！" },
  { time: 5.5, mode: 1, fontSize: 25, color: 0xffffff, text: "配乐一响直接泪目" },
  { time: 6.8, mode: 1, fontSize: 25, color: 0xfca5a5, text: "干杯！致敬十年冒险之旅" },
  { time: 8.2, mode: 5, fontSize: 25, color: 0xe0af68, text: "可在右侧弹幕面板调节透明度、字号、速度与屏蔽词" },
  { time: 9.6, mode: 1, fontSize: 25, color: 0xffffff, text: "芙莉莲当时的表情细节拉满" },
  { time: 11.4, mode: 1, fontSize: 25, color: 0xc4b5fd, text: "ED 神插入！！" },
  { time: 13.0, mode: 1, fontSize: 25, color: 0xffffff, text: "二刷才懂第一集的份量" },
  { time: 15.2, mode: 1, fontSize: 25, color: 0x67e8f9, text: "Windows 上终于有趁手的 Tsukimi 了！" },
];

export const DEMO_LYRICS: LyricLine[] = [
  { Start: 0, Text: "♪ 月見夜想曲 - Tsukimi Nocturne ♪" },
  { Start: 3 * 10_000_000, Text: "静かな夜空に 浮かぶ蒼い月影" },
  { Start: 7 * 10_000_000, Text: "千年を越えて 巡りゆく旅路の果て" },
  { Start: 11 * 10_000_000, Text: "星降る丘で 君の言葉を思い出す" },
];

export function queryDemoItems(filter: {
  parentId?: string;
  includeItemTypes?: string;
  searchTerm?: string;
  isFavorite?: boolean;
  personId?: string;
}): ItemsResult {
  let list = [...DEMO_ITEMS];
  if (filter.parentId === "lib-anime") {
    list = list.filter((i) => i.Id === "series-frieren" || i.Id === "movie-suzume");
  } else if (filter.parentId === "lib-movies") {
    list = list.filter((i) => i.Type === "Movie");
  } else if (filter.parentId === "lib-music") {
    list = list.filter((i) => i.Type === "MusicAlbum");
  } else if (filter.parentId === "album-moonlight") {
    list = list.filter((i) => i.AlbumId === "album-moonlight");
  } else if (filter.parentId === "boxset-scifi") {
    list = list.filter((i) => i.Id === "movie-suzume" || i.Id === "series-frieren");
  }

  if (filter.includeItemTypes) {
    const types = filter.includeItemTypes.split(",").map((s) => s.trim());
    list = list.filter((i) => types.includes(i.Type));
  }

  if (filter.isFavorite) {
    list = list.filter((i) => i.UserData?.IsFavorite);
  }

  if (filter.personId) {
    list = list.filter((i) => i.People?.some((p) => p.Id === filter.personId));
  }

  if (filter.searchTerm) {
    const q = filter.searchTerm.toLowerCase();
    list = list.filter(
      (i) =>
        i.Name.toLowerCase().includes(q) ||
        (i.OriginalTitle || "").toLowerCase().includes(q) ||
        (i.Overview || "").toLowerCase().includes(q)
    );
  }

  return { Items: list, TotalRecordCount: list.length };
}

export function getDemoPerson(personId: string): MediaItem {
  for (const item of DEMO_ITEMS) {
    const found = item.People?.find((p) => p.Id === personId);
    if (found) {
      return {
        Id: found.Id,
        Name: found.Name,
        Type: "Person",
        Overview: `${found.Name} 是活跃于动画与电影领域的知名创作者/声优，代表作包括《${item.Name}》等。`,
        demoPosterGradient: svgPoster(found.Name, found.Role || "演职员", "#334155", "#6366f1"),
      };
    }
  }
  return {
    Id: personId,
    Name: "演职员",
    Type: "Person",
    Overview: "演职员详细信息。",
  };
}

export function getDemoDashboard(): {
  info: ServerSystemInfo;
  sessions: ServerSession[];
  tasks: ScheduledTask[];
  activities: ActivityLogEntry[];
} {
  return {
    info: {
      ServerName: "Tsukimi Demo Media Core",
      Version: "10.10.3",
      ProductName: "Jellyfin / Emby Compatible Demo",
      OperatingSystemDisplayName: "Windows 11 Pro 24H2 (x64)",
      SystemArchitecture: "X64",
      HasPendingRestart: false,
      HasUpdateAvailable: false,
    },
    sessions: [
      {
        Id: "sess-01",
        UserName: "TsukimiAdmin",
        Client: "Tsukimi for Windows",
        DeviceName: "Windows Desktop",
        ApplicationVersion: "0.1.0",
        NowPlayingItem: DEMO_ITEMS[2],
        PlayState: {
          PositionTicks: 380 * 10_000_000,
          IsPaused: false,
          PlayMethod: "DirectPlay",
        },
      },
    ],
    tasks: [
      {
        Id: "task-scan",
        Name: "扫描所有媒体库",
        Description: "扫描磁盘上的新增影片、剧集与音乐文件并更新元数据。",
        Category: "媒体库",
        State: "Idle",
        LastExecutionResult: { Status: "Completed" },
      },
      {
        Id: "task-chap",
        Name: "提取章节预览缩略图",
        Description: "为新入库的视频生成时间轴章节缩略图。",
        Category: "媒体库",
        State: "Idle",
        LastExecutionResult: { Status: "Completed" },
      },
    ],
    activities: [
      {
        Id: 1,
        Name: "TsukimiAdmin 已通过 Tsukimi for Windows 登录",
        Type: "AuthenticationSucceeded",
        Date: new Date().toISOString(),
      },
      {
        Id: 2,
        Name: "媒体库「新番与剧场版」已完成增量扫描",
        Type: "LibraryScanComplete",
        Date: new Date(Date.now() - 3600_000).toISOString(),
      },
    ],
  };
}

export function getDemoRemoteSearch(query: string): RemoteSearchResult[] {
  return [
    {
      Name: query || "葬送的芙莉莲",
      ProductionYear: 2023,
      SearchProviderName: "TheMovieDb",
      Overview: "TMDB 官方匹配条目：包含完整中文简介、演职员表、分级与高清剧照。",
      ProviderIds: { Tmdb: "209867", Imdb: "tt22248376" },
    },
    {
      Name: `${query || "作品"} (Bangumi 番组计划源)`,
      ProductionYear: 2023,
      SearchProviderName: "Bangumi",
      Overview: "Bangumi 动画元数据刮削结果：含中日双语标题、监督/声优精细角色映射。",
      ProviderIds: { Bangumi: "400602" },
    },
  ];
}

export function getDemoRemoteImages(itemName: string): RemoteImageInfo[] {
  return [
    {
      ProviderName: "TheMovieDb",
      Url: svgPoster(itemName, "TMDB 2000x3000 Poster", "#1e3a8a", "#9333ea"),
      Width: 2000,
      Height: 3000,
      Language: "zh",
      CommunityRating: 9.5,
      Type: "Primary",
    },
    {
      ProviderName: "Fanart.tv",
      Url: svgPoster(itemName, "Fanart Textless Edition", "#0f766e", "#2563eb"),
      Width: 1000,
      Height: 1500,
      Language: "ja",
      CommunityRating: 9.1,
      Type: "Primary",
    },
  ];
}
