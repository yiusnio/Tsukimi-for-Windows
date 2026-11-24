import React, { useState } from "react";
import { Check, Disc3, Film, Heart, Play, Star, Tv } from "lucide-react";
import { MediaItem, ServerAccount } from "../types/media";
import { buildImageUrl } from "../services/jellyfinApi";

interface MediaCardProps {
  item: MediaItem;
  account: ServerAccount;
  proxyPort: number;
  landscape?: boolean;
  onClick: (item: MediaItem) => void;
  onQuickPlay?: (item: MediaItem) => void;
}

export const MediaCard: React.FC<MediaCardProps> = ({
  item,
  account,
  proxyPort,
  landscape = false,
  onClick,
  onQuickPlay,
}) => {
  const [imgError, setImgError] = useState(false);

  const imgUrl = buildImageUrl(
    account,
    proxyPort,
    item,
    landscape ? "Backdrop" : "Primary",
    landscape ? 640 : 420
  ) || buildImageUrl(account, proxyPort, item, "Primary", 420);

  const progressPct =
    item.UserData?.PlayedPercentage ??
    (item.UserData?.PlaybackPositionTicks && item.RunTimeTicks
      ? Math.min(100, (item.UserData.PlaybackPositionTicks / item.RunTimeTicks) * 100)
      : 0);

  const subtitle =
    item.Type === "Episode"
      ? `${item.SeriesName || ""} · S${item.ParentIndexNumber ?? 1}E${item.IndexNumber ?? 1}`
      : item.Type === "MusicAlbum" || item.Type === "Audio"
        ? item.AlbumArtist || item.Artists?.[0] || String(item.ProductionYear || "")
        : item.ProductionYear
          ? String(item.ProductionYear)
          : item.Type;

  return (
    <div
      onClick={() => onClick(item)}
      className="group cursor-pointer flex flex-col gap-2 transition-transform duration-200 hover:-translate-y-1"
    >
      <div
        className={`relative w-full ${
          landscape ? "aspect-video" : item.Type === "MusicAlbum" ? "aspect-square" : "aspect-[2/3]"
        } rounded-xl overflow-hidden bg-[#1b1f2e] border border-white/[0.07] group-hover:border-indigo-400/50 shadow-md group-hover:shadow-indigo-500/10 transition`}
      >
        {imgUrl && !imgError ? (
          <img
            src={imgUrl}
            alt={item.Name}
            loading="lazy"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-slate-800 via-[#1e2436] to-indigo-950 flex flex-col items-center justify-center p-3 text-center">
            {item.Type === "MusicAlbum" || item.Type === "Audio" ? (
              <Disc3 className="w-9 h-9 text-indigo-300/60 mb-2" />
            ) : item.Type === "Series" || item.Type === "Episode" ? (
              <Tv className="w-9 h-9 text-indigo-300/60 mb-2" />
            ) : (
              <Film className="w-9 h-9 text-indigo-300/60 mb-2" />
            )}
            <span className="text-xs font-medium text-slate-300 line-clamp-2">{item.Name}</span>
          </div>
        )}

        {/* Top Badges */}
        <div className="absolute top-2 left-2 right-2 flex items-center justify-between pointer-events-none">
          {item.CommunityRating ? (
            <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur-md text-[11px] font-semibold text-amber-300">
              <Star className="w-3 h-3 fill-amber-300 text-amber-300" />
              {item.CommunityRating.toFixed(1)}
            </span>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-1">
            {item.UserData?.IsFavorite && (
              <span className="w-6 h-6 rounded-full bg-black/65 backdrop-blur-md flex items-center justify-center">
                <Heart className="w-3 h-3 fill-rose-400 text-rose-400" />
              </span>
            )}
            {item.UserData?.Played ? (
              <span className="w-6 h-6 rounded-full bg-indigo-500/90 text-white flex items-center justify-center shadow">
                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              </span>
            ) : item.UserData?.UnplayedItemCount ? (
              <span className="px-1.5 py-0.5 rounded-full bg-indigo-500/90 text-white text-[10px] font-bold shadow">
                {item.UserData.UnplayedItemCount}
              </span>
            ) : null}
          </div>
        </div>

        {/* Hover Quick Play Overlay */}
        {onQuickPlay && (
          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onQuickPlay(item);
              }}
              title="立即播放"
              className="w-11 h-11 rounded-full bg-indigo-500 hover:bg-indigo-400 text-white flex items-center justify-center shadow-lg shadow-indigo-950/60 transform scale-90 group-hover:scale-100 transition"
            >
              <Play className="w-5 h-5 fill-white ml-0.5" />
            </button>
          </div>
        )}

        {/* Resume Progress Bar */}
        {progressPct > 0 && progressPct < 99 && (
          <div className="absolute bottom-0 inset-x-0 h-1 bg-black/60">
            <div
              className="h-full bg-indigo-400 rounded-r-full"
              style={{ width: `${Math.max(4, progressPct)}%` }}
            />
          </div>
        )}
      </div>

      <div className="px-0.5">
        <div className="text-sm font-medium text-slate-100 truncate group-hover:text-indigo-300 transition">
          {item.Name}
        </div>
        <div className="text-xs text-slate-400 truncate mt-0.5">{subtitle}</div>
      </div>
    </div>
  );
};
