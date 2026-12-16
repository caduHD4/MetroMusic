import { useLowPerf } from "../lib/perf";
import { useCanvas } from "../lib/canvas";
import { useVideo } from "../lib/video";
import { playerNow } from "../lib/clock";
import { useCoverTone } from "../lib/coverTone";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, Reorder } from "motion/react";
import { AudioLines, Cast, Check, Expand, Music, Shrink, Video, ChevronDown, Ellipsis, Gauge, GripVertical, Heart, Info, ListMusic, ListPlus, Maximize2, MicVocal, Minimize2, Moon, Pause, PictureInPicture2, Play, Repeat, Repeat1, RotateCcw, Share2, Shuffle, SkipBack, SkipForward, SlidersHorizontal, Trash2, TriangleAlert, Volume1, Volume2, VolumeX, Waypoints, X, Copy } from "lucide-react";
import { artistOf, albumOf, getArtist, getLyrics, getTrack, getTracks, sourceName, type SourceId, type Track } from "../lib/catalog";
import { sleepMenu, trackMenu } from "../lib/menus";
import { copyText, cx, fmtCount, fmtLong, fmtTime } from "../lib/util";
import { useLib } from "../store/library";
import { useCurrent, usePlayer, useProvider } from "../store/player";
import { setSetting, useSetting } from "../store/settings";
import { nav, openDialog, toast, useUI } from "../store/ui";
import { ensureLyrics, useLyricsStore } from "../lib/lyricsStore";
import { LyricLineNow, LyricsMenuButton, LyricsView } from "./Lyrics";
import { SourceIcon } from "../lib/brands";
import { isNativeMac } from "../lib/native";
import { WindowControls } from "./WindowControls";
import { Badge, Btn, Cover, coverBg, Empty, Eq, Explicit, IconBtn, Range, Segmented, Spinner } from "./ui";

// ───────── Barra de progresso
const WAVE = (w: number, a: number) => `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='${w}' height='12'%3E%3Cpath d='M0 6 Q${w / 4} ${6 - a} ${w / 2} 6 T${w} 6' fill='none' stroke='%23fff' stroke-width='3' stroke-linecap='round'/%3E%3C/svg%3E")`;

export function Seek({ times = "side", className }: { times?: "side" | "below" | "none"; className?: string }) {
  const t = useCurrent();
  const pos = usePlayer((s) => s.position), playing = usePlayer((s) => s.playing);
  const style = useSetting<string>("sliderStyle");
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const dur = t?.duration ?? 0;
  const at = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
  const p = dur ? (drag ?? pos / dur) : 0;
  const wavy = style === "wavy" || style === "squiggly";
  const bar = (
    <div ref={ref} role="slider" aria-label="Posição" aria-valuemin={0} aria-valuemax={dur} aria-valuenow={Math.round(pos)} tabIndex={0}
      className="group relative flex-1 h-5 flex items-center cursor-pointer touch-none"
      onPointerDown={(e) => { if (!dur) return; e.currentTarget.setPointerCapture(e.pointerId); setDrag(at(e)); }}
      onPointerMove={(e) => { setHover(at(e)); if (drag !== null) setDrag(at(e)); }}
      onPointerUp={(e) => { if (drag !== null) { usePlayer.getState().seek(at(e) * dur); setDrag(null); } }}
      onPointerLeave={() => setHover(null)}
      onKeyDown={(e) => { if (e.key === "ArrowRight") usePlayer.getState().seek(pos + 5); if (e.key === "ArrowLeft") usePlayer.getState().seek(pos - 5); }}>
      <div className={cx("absolute inset-x-0 rounded-full bg-t1/15 transition-[height]", style === "slim" ? "h-0.5 group-hover:h-1" : "h-1 group-hover:h-1.5")} />
      {wavy ? (
        <div className="absolute left-0 h-3 bg-accent" style={{ width: `${p * 100}%`, maskImage: WAVE(style === "wavy" ? 26 : 14, style === "wavy" ? 4 : 5.5), WebkitMaskImage: WAVE(style === "wavy" ? 26 : 14, style === "wavy" ? 4 : 5.5), maskRepeat: "repeat-x", WebkitMaskRepeat: "repeat-x", animation: playing ? "wave 1.1s linear infinite" : undefined }} />
      ) : (
        <div className={cx("absolute left-0 rounded-full bg-accent transition-[height]", style === "slim" ? "h-0.5 group-hover:h-1" : "h-1 group-hover:h-1.5")} style={{ width: `${p * 100}%` }} />
      )}
      <div className={cx("absolute size-3.5 -ml-1.75 rounded-full bg-t1 shadow-md transition-transform duration-150", drag !== null ? "scale-110" : wavy ? "scale-100" : "scale-0 group-hover:scale-100")} style={{ left: `${p * 100}%` }} />
      {hover !== null && dur > 0 && <div className="absolute -top-8 -translate-x-1/2 px-2 h-6 grid place-items-center rounded-md bg-s3 text-[0.76rem] tnum font-medium pointer-events-none shadow-lg" style={{ left: `${(drag ?? hover) * 100}%` }}>{fmtTime((drag ?? hover) * dur)}</div>}
    </div>
  );
  const cur = fmtTime(drag !== null ? drag * dur : pos), end = fmtTime(dur);
  if (times === "none") return <div className={cx("flex", className)}>{bar}</div>;
  if (times === "below") return <div className={className}><div className="flex">{bar}</div><div className="flex justify-between text-t2 text-[0.8rem] tnum mt-1"><span>{cur}</span><span>{end}</span></div></div>;
  return <div className={cx("flex items-center gap-2.5 text-t3 text-[0.76rem] tnum", className)}><span className="w-9 text-right">{cur}</span>{bar}<span className="w-9">{end}</span></div>;
}

function PlayButton({ size = 40, big }: { size?: number; big?: boolean }) {
  const playing = usePlayer((s) => s.playing), buffering = usePlayer((s) => s.buffering), toggle = usePlayer((s) => s.toggle);
  const style = useSetting<string>("playerButtons");
  return (
    <button aria-label={playing ? "Pausar (Espaço)" : "Tocar (Espaço)"} title={playing ? "Pausar (Espaço)" : "Tocar (Espaço)"} onClick={toggle} style={{ width: size, height: size }}
      className={cx("relative grid place-items-center rounded-full shrink-0 transition-transform duration-150 hover:scale-105 active:scale-92", style === "default" ? "bg-t1 text-bg" : style === "primary" ? "bg-accent text-accent-fg" : "bg-s3 text-t1")}>
      {buffering && <span className="absolute -inset-1 rounded-full border-2 border-accent border-t-transparent animate-spin" />}
      <motion.span key={playing ? "p" : "s"} initial={{ scale: 0.6, rotate: -25 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 600, damping: 26 }} className="relative grid place-items-center">
        {playing ? <Pause style={{ width: size * (big ? 0.4 : 0.45), height: size * (big ? 0.4 : 0.45) }} fill="currentColor" strokeWidth={0} /> : <Play style={{ width: size * 0.45, height: size * 0.45, marginLeft: size * 0.06 }} fill="currentColor" strokeWidth={0} />}
      </motion.span>
    </button>
  );
}

function Transport({ big }: { big?: boolean }) {
  const shuffle = usePlayer((s) => s.shuffle), repeat = usePlayer((s) => s.repeat);
  const P = usePlayer.getState();
  const s = big ? 46 : 34;
  return (
    <div className={cx("flex items-center justify-center", big ? "gap-5" : "gap-2.5")}>
      <IconBtn label={shuffle ? "Aleatório ligado (S)" : "Aleatório (S)"} active={shuffle} size={s} onClick={P.toggleShuffle}><Shuffle /></IconBtn>
      <IconBtn label="Anterior (Ctrl+←)" size={s} onClick={P.prev} className="text-t1 [&>svg]:size-5"><SkipBack fill="currentColor" /></IconBtn>
      <PlayButton size={big ? 68 : 40} big={big} />
      <IconBtn label="Próxima (Ctrl+→)" size={s} onClick={() => P.next()} className="text-t1 [&>svg]:size-5"><SkipForward fill="currentColor" /></IconBtn>
      <IconBtn label={repeat === "off" ? "Repetir (R)" : repeat === "all" ? "Repetindo a fila (R)" : "Repetindo esta música (R)"} active={repeat !== "off"} size={s} onClick={P.cycleRepeat}>{repeat === "one" ? <Repeat1 /> : <Repeat />}</IconBtn>
    </div>
  );
}

const liveCodec = (c: string) => (c.startsWith("mp4a") || c === "aac" ? "AAC" : c.toUpperCase());

export function QualityBadge({ t, onClick }: { t: Track; onClick?: () => void }) {
  const provider = useProvider(t)!;
  const info = usePlayer((s) => s.info);
  const live = t.ext && info?.key === t.id ? info : null; // codec e fonte reais, vindos do backend
  const preview = live?.source === "deezer-preview";
  const shown = (live ? (preview ? "deezer" : live.source) : provider) as SourceId;
  const shownName = preview ? "Deezer · trecho de 30 s" : sourceName(shown);
  const label = live ? `${liveCodec(live.codec)} ${Math.round(live.bitrate / 1000)} kbps` : t.ext ? "…" : t.tier === "Hi-Res" ? "Hi-Res Lossless" : t.tier === "Lossless" ? "Lossless" : t.tier === "Atmos" ? "Dolby Atmos" : `${t.format} ${t.bitrate}`;
  return (
    <button title={`${shownName} · ${label}\nClique para escolher a fonte`} onClick={onClick ?? (() => openDialog("source", { id: t.id }))}
      className="inline-flex items-center gap-1.5 h-6 px-2 rounded-md bg-t1/8 hover:bg-t1/14 text-t2 text-[0.7rem] font-semibold tracking-wide uppercase whitespace-nowrap transition-colors">
      {t.tier && <AudioLines className="size-3.5 text-accent" />}{label}<span className="text-t3 normal-case font-medium inline-flex items-center gap-1.5">· <SourceIcon id={shown} size={13} />{shownName}</span>
    </button>
  );
}

function LikeBtn({ id, size = 34 }: { id: string; size?: number }) {
  const liked = useLib((s) => s.liked.includes(id));
  return (
    <IconBtn label={liked ? "Remover curtida (L)" : "Curtir (L)"} size={size} onClick={() => useLib.getState().toggleLike(id)} className={liked ? "!text-accent" : ""}>
      <motion.span key={String(liked)} initial={{ scale: liked ? 0.4 : 1 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 14 }} className="grid"><Heart className="size-[1.15rem]" fill={liked ? "currentColor" : "none"} /></motion.span>
    </IconBtn>
  );
}

function Volume() {
  const volume = usePlayer((s) => s.volume), muted = usePlayer((s) => s.muted);
  const v = muted ? 0 : volume;
  return (
    <div className="flex items-center gap-1 group/vol" onWheel={(e) => usePlayer.getState().setVolume(volume + (e.deltaY < 0 ? 0.05 : -0.05))}>
      <IconBtn label={muted ? "Ativar som (M)" : "Silenciar (M)"} size={34} onClick={usePlayer.getState().toggleMute}>{v === 0 ? <VolumeX /> : v < 0.5 ? <Volume1 /> : <Volume2 />}</IconBtn>
      <Range label="Volume" value={v} onChange={(x) => usePlayer.getState().setVolume(x)} className="w-24" fill="var(--t1)" />
    </div>
  );
}

// ───────── Barra do player (sempre visível)
export function PlayerBar() {
  const t = useCurrent();
  const panel = useUI((s) => s.panel), togglePanel = useUI((s) => s.togglePanel), setNowPlaying = useUI((s) => s.setNowPlaying), openMenu = useUI((s) => s.openMenu), openMenuAt = useUI((s) => s.openMenuAt);
  const sleep = usePlayer((s) => s.sleep), error = usePlayer((s) => s.error), speed = usePlayer((s) => s.speed);
  const bg = useSetting<string>("miniPlayerBackground"), hideThumb = useSetting<boolean>("hidePlayerThumbnail"), legacy = useSetting<boolean>("legacyQualityLabel");
  if (!t) return (
    <footer className="h-[5.6rem] shrink-0 border-t border-line bg-s1 grid place-items-center text-t3">Nenhuma música tocando — escolha algo para começar.</footer>
  );
  return (
    <footer className={cx("relative h-[5.6rem] shrink-0 border-t border-line grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)] items-center gap-4 px-4", bg === "transparent" ? "bg-s1/60 backdrop-blur-2xl" : "bg-s1")}
      onContextMenu={(e) => openMenu(e, trackMenu(t))}>
      {bg === "tinted" && <div className="absolute inset-0 pointer-events-none transition-[background] duration-700" style={{ background: `linear-gradient(100deg, oklch(0.5 0.13 ${t.hue} / 0.2), transparent 45%)` }} />}
      {/* faixa atual */}
      <div className="relative flex items-center gap-3.5 min-w-0">
        <button aria-label="Abrir Tocando agora (F)" title="Abrir Tocando agora (F)" onClick={() => setNowPlaying(true)} className="group relative shrink-0">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div key={t.id} initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.85 }} transition={{ duration: 0.22 }}>
              {hideThumb ? <div className="size-14 rounded-lg bg-s3 grid place-items-center text-accent"><AudioLines /></div> : <Cover hue={t.hue} seed={t.seed} src={t.art} className="size-14 rounded-lg shadow-lg shadow-black/30" />}
            </motion.div>
          </AnimatePresence>
          <span className="absolute inset-0 rounded-lg bg-black/55 grid place-items-center opacity-0 group-hover:opacity-100 transition-opacity"><Maximize2 className="size-5 text-white" /></span>
        </button>
        <div className="min-w-0">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={t.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.16 }} className="min-w-0">
              <button className="block max-w-full truncate font-semibold hover:underline text-left" onClick={() => nav(t.episode ? `podcast/${t.podcastId}` : `album/${t.albumId}`)}>{t.title}</button>
              <div className="flex items-center gap-1.5 text-t3 text-[0.84rem] min-w-0">{t.explicit && <Explicit />}<button className="truncate hover:underline hover:text-t1" onClick={() => nav(t.episode ? `podcast/${t.podcastId}` : `artist/${t.artistId}`)}>{artistOf(t)}</button></div>
            </motion.div>
          </AnimatePresence>
        </div>
        <LikeBtn id={t.id} />
      </div>
      {/* transporte */}
      <div className="relative flex flex-col gap-1 min-w-0">
        {error ? (
          <div className="flex items-center justify-center gap-3 h-[3.4rem] text-[0.88rem]">
            <TriangleAlert className="size-5 text-danger shrink-0" /><span className="truncate"><b className="font-semibold">Erro de reprodução.</b> <span className="text-t3">{error}</span></span>
            <Btn size="sm" icon={<RotateCcw />} onClick={() => usePlayer.getState().toggle()}>Tentar de novo</Btn>
            <Btn size="sm" variant="ghost" onClick={() => { usePlayer.getState().setError(null); usePlayer.getState().next(); }}>Pular</Btn>
            <IconBtn label="Copiar erro" size={30} onClick={() => { copyText(error); toast("Erro copiado"); }}><Copy /></IconBtn>
          </div>
        ) : <><Transport /><Seek /></>}
        {legacy && !error && <div className="absolute -bottom-3.5 inset-x-0 text-center text-t3 text-[0.66rem]">{t.format} · {t.bitrate} · {t.sampleRate}</div>}
      </div>
      {/* extras */}
      <div className="relative flex items-center justify-end gap-0.5 min-w-0">
        <div className="hidden xl:block mr-2"><QualityBadge t={t} /></div>
        {speed !== 1 && <button onClick={() => openDialog("tempo")} className="h-6 px-2 rounded-md bg-accent-soft text-accent text-[0.72rem] font-semibold tnum mr-1">{speed.toFixed(2).replace(".", ",")}×</button>}
        <IconBtn label="Timer de sono" active={!!sleep} size={34} onClick={(e) => openMenuAt(e.currentTarget, sleepMenu())}><Moon /></IconBtn>
        <IconBtn label="Letra (Y)" active={panel === "lyrics"} size={34} onClick={() => togglePanel("lyrics")}><MicVocal /></IconBtn>
        <IconBtn label="Fila (Q)" active={panel === "queue"} size={34} onClick={() => togglePanel("queue")}><ListMusic /></IconBtn>
        <IconBtn label="Detalhes da faixa" active={panel === "details"} size={34} onClick={() => togglePanel("details")} className="hidden lg:grid"><Info /></IconBtn>
        <Volume />
        <IconBtn label="Mais opções" size={34} onClick={(e) => openMenuAt(e.currentTarget, playerMenu(t))}><Ellipsis /></IconBtn>
      </div>
    </footer>
  );
}

export const playerMenu = (t: Track) => [
  { label: "Equalizador", icon: <SlidersHorizontal />, onClick: () => nav("equalizer") },
  { label: "Velocidade e tom…", icon: <Gauge />, onClick: () => openDialog("tempo") },
  { label: "Escolher fonte de áudio", icon: <Waypoints />, onClick: () => openDialog("source", { id: t.id }) },
  { label: "Transmitir para dispositivo…", icon: <Cast />, onClick: () => openDialog("cast") },
  { label: "Mini-player", icon: <PictureInPicture2 />, onClick: () => openDialog("mini") },
  { divider: true },
  ...trackMenu(t),
];

// ───────── Painel lateral: fila, letra, detalhes
export function RightPanel() {
  const panel = useUI((s) => s.panel), setPanel = useUI((s) => s.setPanel);
  const t = useCurrent();
  return (
    <AnimatePresence initial={false}>
      {panel && (
        <motion.aside key="panel" initial={{ width: 0, opacity: 0 }} animate={{ width: 368, opacity: 1 }} exit={{ width: 0, opacity: 0 }} transition={{ type: "spring", stiffness: 420, damping: 40 }} className="shrink-0 overflow-hidden border-l border-line bg-s1/60 max-[1100px]:absolute max-[1100px]:right-0 max-[1100px]:inset-y-0 max-[1100px]:z-40 max-[1100px]:bg-s1 max-[1100px]:shadow-2xl">
          <div className="w-[368px] h-full flex flex-col">
            <div className="flex items-center gap-2 h-14 px-4 shrink-0">
              <Segmented id="panel" value={panel} onChange={(v) => setPanel(v)} options={[["queue", "Fila"], ["lyrics", "Letra"], ["details", "Detalhes"]]} />
              <div className="flex-1" />
              {panel === "lyrics" && t && <LyricsMenuButton track={t} />}
              <IconBtn label="Fechar painel" size={32} onClick={() => setPanel(null)}><X /></IconBtn>
            </div>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={panel} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} transition={{ duration: 0.14 }} className="flex-1 min-h-0 flex flex-col">
                {!t ? <Empty icon={<ListMusic />} title="Nada tocando" /> : panel === "queue" ? <QueuePanel /> : panel === "lyrics" ? <LyricsView track={t} scale={0.78} className="flex-1 px-5" /> : <DetailsPanel t={t} />}
              </motion.div>
            </AnimatePresence>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

function QueueRow({ id, index, current }: { id: string; index: number; current?: boolean }) {
  const t = getTrack(id); const openMenu = useUI((s) => s.openMenu); const playing = usePlayer((s) => s.playing);
  if (!t) return null;
  return (
    <div className={cx("group flex items-center gap-3 h-14 px-2 rounded-lg", current ? "bg-accent-soft" : "hover:bg-s2")} onDoubleClick={() => usePlayer.getState().jump(index)} onContextMenu={(e) => openMenu(e, trackMenu(t, { queueIndex: index }))}>
      {!current && <GripVertical className="size-4 text-t3 opacity-0 group-hover:opacity-100 cursor-grab shrink-0 -mr-1.5" />}
      <button className="relative shrink-0" aria-label="Tocar" onClick={() => (current ? usePlayer.getState().toggle() : usePlayer.getState().jump(index))}>
        <Cover hue={t.hue} seed={t.seed} src={t.art} className="size-10 rounded-md" />
        <span className={cx("absolute inset-0 rounded-md bg-black/55 grid place-items-center", current ? "opacity-100" : "opacity-0 group-hover:opacity-100")}>{current ? <Eq paused={!playing} /> : <Play className="size-4 text-white" fill="currentColor" />}</span>
      </button>
      <div className="min-w-0 flex-1">
        <div className={cx("truncate font-medium text-[0.92rem]", current && "text-accent")}>{t.title}</div>
        <div className="truncate text-t3 text-[0.8rem]">{artistOf(t)}</div>
      </div>
      <span className="text-t3 text-[0.78rem] tnum group-hover:hidden">{fmtTime(t.duration)}</span>
      {!current && <IconBtn label="Remover da fila" size={28} className="hidden group-hover:grid" onClick={() => usePlayer.getState().remove(index)}><X /></IconBtn>}
    </div>
  );
}

export function QueuePanel() {
  const queue = usePlayer((s) => s.queue), index = usePlayer((s) => s.index), title = usePlayer((s) => s.queueTitle), radioOf = usePlayer((s) => s.radioOf);
  const similar = useSetting<boolean>("similarContent");
  const upcoming = queue.slice(index + 1);
  // a mesma faixa pode aparecer mais de uma vez na fila (rádio do YouTube): a chave leva o número da ocorrência
  const seen = new Map<string, number>();
  const upKeys = upcoming.map((id) => { const n = (seen.get(id) ?? 0) + 1; seen.set(id, n); return `${id}#${n}`; });
  const total = getTracks(upcoming).reduce((s, t) => s + t.duration, 0);
  const [showPast, setShowPast] = useState(false);
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-6">
      {index > 0 && (
        <button className="text-t3 hover:text-t1 text-[0.8rem] font-medium px-2 mb-1" onClick={() => setShowPast(!showPast)}>{showPast ? "Esconder" : "Mostrar"} anteriores ({index})</button>
      )}
      {showPast && queue.slice(0, index).map((id, i) => <div key={id + i} className="opacity-60"><QueueRow id={id} index={i} /></div>)}
      <div className="px-2 pt-1 pb-1.5 text-[0.72rem] font-semibold uppercase tracking-wider text-t3">Tocando agora{title && <span className="normal-case tracking-normal font-medium"> · {title}</span>}</div>
      <QueueRow id={queue[index]} index={index} current />
      <div className="flex items-center gap-1 px-2 pt-5 pb-1.5">
        <div className="flex-1 text-[0.72rem] font-semibold uppercase tracking-wider text-t3">A seguir <span className="normal-case tracking-normal font-medium">· {upcoming.length} músicas · {fmtLong(total)}</span></div>
        <IconBtn label="Salvar fila como playlist" size={28} onClick={() => openDialog("createPlaylist", { trackIds: queue })}><ListPlus /></IconBtn>
        <IconBtn label="Limpar a seguir" size={28} disabled={!upcoming.length} onClick={() => usePlayer.getState().clearUpcoming()}><Trash2 /></IconBtn>
      </div>
      {upcoming.length === 0 ? (
        <div className="px-2 py-6 text-t3 text-[0.88rem]">{similar ? "A fila acabou. Músicas parecidas entram sozinhas quando esta terminar." : "A fila acabou."}</div>
      ) : (
        <Reorder.Group axis="y" values={upKeys} onReorder={(ks: string[]) => usePlayer.getState().reorder([...queue.slice(0, index + 1), ...ks.map((k) => k.slice(0, k.lastIndexOf("#")))])}>
          {upcoming.map((id, i) => (
            <Reorder.Item key={upKeys[i]} value={upKeys[i]} whileDrag={{ scale: 1.02, boxShadow: "0 10px 30px #0008", zIndex: 5 }} className="rounded-lg bg-transparent relative">
              <QueueRow id={id} index={index + 1 + i} />
            </Reorder.Item>
          ))}
        </Reorder.Group>
      )}
      {radioOf && <div className="mx-2 mt-4 p-3 rounded-xl bg-s2 text-t2 text-[0.84rem]">Rádio baseada em <b className="text-t1 font-semibold">{getTrack(radioOf)?.title}</b>. Novas músicas parecidas entram conforme a fila anda.</div>}
    </div>
  );
}

function DetailsPanel({ t }: { t: Track }) {
  const artist = getArtist(t.artistId)!;
  const followed = useLib((s) => s.followed.includes(t.artistId));
  const provider = useProvider(t)!;
  const next = usePlayer((s) => getTrack(s.queue[s.index + 1]));
  const info = usePlayer((s) => s.info);
  const live = t.ext && info?.key === t.id ? info : null;
  const rows: [string, string][] = [["Fonte", live ? (live.source === "deezer-preview" ? "Deezer · trecho de 30 s" : sourceName(live.source as SourceId)) : sourceName(provider)], ["Formato", live ? liveCodec(live.codec) : t.format], ["Taxa de bits", live ? `${Math.round(live.bitrate / 1000)} kbps` : t.bitrate], ["Amostragem", t.sampleRate], ["Loudness", "−9,8 LUFS (normalizado para −14)"], ["Reproduções", fmtCount(t.plays)]];
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-5 pb-8">
      <Cover hue={t.hue} seed={t.seed} src={t.art} className="w-full rounded-2xl shadow-xl shadow-black/30" />
      <div className="mt-4 text-[1.25rem] font-semibold leading-tight">{t.title}</div>
      <div className="text-t2">{artistOf(t)}{!t.episode && <span className="text-t3"> · {albumOf(t)}</span>}</div>
      <div className="mt-3"><QualityBadge t={t} /></div>
      {!t.episode && (
        <div className="mt-5 p-4 rounded-2xl bg-s2">
          <div className="flex items-center gap-3">
            <Cover hue={artist.hue} seed={artist.seed} artist className="size-12" />
            <button className="flex-1 min-w-0 text-left" onClick={() => nav(`artist/${artist.id}`)}><div className="font-semibold truncate hover:underline">{artist.name}</div><div className="text-t3 text-[0.82rem]">{fmtCount(artist.listeners)} ouvintes mensais</div></button>
            <Btn size="sm" variant={followed ? "outline" : "soft"} className={followed ? "" : "!bg-s3"} onClick={() => useLib.getState().toggleFollow(artist.id)}>{followed ? "Seguindo" : "Seguir"}</Btn>
          </div>
          <p className="mt-3 text-t2 text-[0.86rem] line-clamp-2">{artist.bio}</p>
        </div>
      )}
      <div className="mt-5 text-[0.72rem] font-semibold uppercase tracking-wider text-t3 mb-2">Áudio</div>
      <div className="rounded-2xl bg-s2 divide-y divide-line">
        {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 px-4 h-10 items-center text-[0.86rem]"><span className="text-t3">{k}</span><span className="tnum truncate">{v}</span></div>)}
      </div>
      <Btn variant="ghost" size="sm" className="mt-2" icon={<Info />} onClick={() => openDialog("details", { id: t.id })}>Todos os detalhes</Btn>
      {next && (<>
        <div className="mt-5 text-[0.72rem] font-semibold uppercase tracking-wider text-t3 mb-2">A seguir</div>
        <button className="w-full flex items-center gap-3 p-2.5 rounded-2xl bg-s2 hover:bg-s3 text-left transition-colors" onClick={() => usePlayer.getState().next()}>
          <Cover hue={next.hue} seed={next.seed} src={next.art} className="size-11 rounded-lg" /><div className="min-w-0"><div className="truncate font-medium">{next.title}</div><div className="truncate text-t3 text-[0.82rem]">{artistOf(next)}</div></div>
        </button>
      </>)}
    </div>
  );
}

// ───────── Tocando agora (tela cheia)
function Backdrop({ t }: { t: Track }) {
  const chosen = useSetting<string>("playerBackground");
  const low = useLowPerf();
  // modo leve: nada de desfoque gigante nem vídeo de fundo; o desfoque vira gradiente com a cor da capa
  const mode = low ? (chosen === "galaxyBlur" ? "galaxy" : chosen === "blur" || chosen === "movingBlur" ? "gradient" : chosen) : chosen;
  const fade = useSetting<boolean>("expCoverFade") && !low, canvasBg = useCanvas(fade ? t : null);
  const adaptive = useSetting<boolean>("expGalaxyAdaptive") && !low, mirrored = useSetting<boolean>("expGalaxyMirrored") && !low;
  const blurry = mode === "blur" || mode === "movingBlur" || mode === "galaxyBlur";
  // as cores e o brilho da capa só são lidos se alguma das duas opções pedir
  const tone = useCoverTone(t.art, (adaptive && (mode === "galaxy" || mode === "galaxyBlur")) || (mirrored && blurry));
  const base = `oklch(0.16 0.04 ${t.hue})`;
  // "Transparência adaptativa": capa clara deixa as estrelas mais discretas; capa escura, mais visíveis
  const galaxyOpacity = adaptive && tone ? 0.3 + 0.65 * (1 - tone.light) : mode === "galaxyBlur" ? 0.6 : 1;
  return (
    <div className="absolute inset-0 overflow-hidden transition-colors duration-700" style={{ background: mode === "solid" ? "var(--bg)" : base }}>
      {mode === "gradient" && <div className="absolute inset-0" style={{ background: `linear-gradient(160deg, oklch(0.42 0.13 ${t.hue}), oklch(0.2 0.06 ${(t.hue + 30) % 360}) 55%, oklch(0.12 0.03 ${t.hue}))` }} />}
      {(mode === "blur" || mode === "movingBlur" || mode === "galaxyBlur") && (
        <AnimatePresence>
          <motion.div key={t.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 1 }} className="absolute inset-0">
            <div className={cx("absolute -inset-[20%] blur-[90px] saturate-150 opacity-80", mode === "movingBlur" && "drift")} style={{ background: t.art ? `center / cover url("${t.art}")` : coverBg(t.hue, t.seed) }} />
            {mode === "movingBlur" && <div className="absolute -inset-[30%] blur-[110px] opacity-50 mix-blend-screen drift-rev" style={{ background: coverBg((t.hue + 40) % 360, t.seed + 1) }} />}
            {/* "Cores espelhadas": a capa desfocada refletida e as cores marcantes dos dois lados, com o fundo ainda escuro */}
            {mirrored && t.art && <div className="absolute -inset-[20%] blur-[90px] saturate-150 opacity-40 mix-blend-screen" style={{ background: `center / cover url("${t.art}")`, transform: "scaleX(-1)" }} />}
            {mirrored && tone && tone.colors.length > 0 && <div className="absolute inset-0 blur-[60px] opacity-60 mix-blend-screen" style={{ background: [
              `radial-gradient(55% 60% at 12% 30%, ${tone.colors[0]}, transparent 70%)`,
              `radial-gradient(55% 60% at 88% 30%, ${tone.colors[1] ?? tone.colors[0]}, transparent 70%)`,
              `radial-gradient(70% 50% at 50% 100%, ${tone.colors[2] ?? tone.colors[0]}, transparent 75%)`].join(",") }} />}
          </motion.div>
        </AnimatePresence>
      )}
      {(mode === "galaxy" || mode === "galaxyBlur") && <div className={cx("absolute inset-0 galaxy transition-opacity duration-700", mode === "galaxyBlur" && "mix-blend-screen")} style={{ ["--h" as any]: t.hue, opacity: galaxyOpacity }} />}
      {mode === "ada" && <div className="absolute inset-0 bg-ada" />}
      {/* "Dissolver a capa animada no fundo": o vídeo do Canvas, desfocado, atrás de tudo */}
      {fade && canvasBg && mode !== "solid" && <video key={canvasBg} src={canvasBg} autoPlay loop muted playsInline data-canvas-bg className="absolute inset-0 size-full object-cover opacity-70 blur-2xl scale-125 animate-[fade_1s_ease]" />}
      {mode !== "solid" && <div className="absolute inset-0 bg-black/45" />}
    </div>
  );
}

/** Vídeo da faixa, sem som: o áudio continua sendo o do motor, e o vídeo só acompanha a posição dele. */
function TrackVideo({ src, onError, className }: { src: string; onError: () => void; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const playing = usePlayer((s) => s.playing && !s.buffering), speed = usePlayer((s) => s.speed);
  useEffect(() => {
    const sync = () => {
      const v = ref.current; if (!v) return;
      const at = playerNow(), ended = Number.isFinite(v.duration) && at >= v.duration - 0.1;
      if (v.readyState >= 1 && !v.seeking && !ended && Math.abs(v.currentTime - at) > (playing ? 0.35 : 0.08)) v.currentTime = at;
      v.playbackRate = speed;
      if (playing && !ended) { if (v.paused) v.play().catch(() => {}); } else if (!v.paused) v.pause();
    };
    sync();
    const id = setInterval(sync, 400);
    return () => clearInterval(id);
  }, [playing, speed, src]);
  return <video ref={ref} src={src} muted playsInline preload="auto" onError={onError} data-track-video className={cx("absolute inset-0 size-full bg-black animate-[fade_0.4s_ease]", className)} />;
}

type VideoSize = "normal" | "big" | "full";

/** Onde a letra fica com o vídeo expandido. */
type VideoLyrics = "below" | "side" | "dim" | "blur" | "off";
const VIDEO_LYRICS: [VideoLyrics, string][] = [["below", "Embaixo do vídeo"], ["side", "Ao lado do vídeo"], ["dim", "No vídeo, escurecido"], ["blur", "No vídeo, com blur"], ["off", "Sem letra"]];
/** Largura do vídeo expandido: a maior que cabe na altura que sobra em cada disposição. */
const BIG_WIDTH: Record<VideoLyrics, string> = {
  below: "w-[min(86vw,max(20rem,calc((100vh-30rem)*16/9)))]",
  side: "w-[min(52vw,calc((100vh-23rem)*16/9))] max-[900px]:w-[86vw]",
  dim: "w-[min(86vw,calc((100vh-23rem)*16/9))]",
  blur: "w-[min(86vw,calc((100vh-23rem)*16/9))]",
  off: "w-[min(86vw,calc((100vh-23rem)*16/9))]",
};

/** O clipe com os botões de tamanho. Em tela cheia sai do layout (portal) e a janela do app vai junto. */
function VideoStage({ src, size, setSize, onError, overlay }: { src: string; size: VideoSize; setSize: (s: VideoSize) => void; onError: () => void; overlay?: React.ReactNode }) {
  const full = size === "full";
  useEffect(() => {
    if (!full) return;
    let restore = () => {}, gone = false;
    import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const w = getCurrentWindow();
      if (gone || (await w.isFullscreen())) return; // já estava em tela cheia: não mexe na janela
      restore = () => void w.setFullscreen(false);
      await w.setFullscreen(true);
      if (gone) restore();
    }).catch(() => {});
    // Esc sai da tela cheia antes de o atalho global fechar o Tocando agora
    const onKey = (e: KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); setSize("normal"); };
    window.addEventListener("keydown", onKey, true);
    return () => { gone = true; restore(); window.removeEventListener("keydown", onKey, true); };
  }, [full, setSize]);
  const buttons = (
    <div className="absolute top-2 right-2 z-10 flex gap-1.5 opacity-0 group-hover/video:opacity-100 focus-within:opacity-100 transition-opacity" onDoubleClick={(e) => e.stopPropagation()}>
      {!full && <IconBtn label={size === "big" ? "Diminuir o vídeo" : "Aumentar o vídeo"} size={36} className="!bg-black/60 !text-white hover:!bg-black/80" onClick={() => setSize(size === "big" ? "normal" : "big")}>{size === "big" ? <Minimize2 /> : <Maximize2 />}</IconBtn>}
      <IconBtn label={full ? "Sair da tela cheia (Esc)" : "Tela cheia"} size={36} className="!bg-black/60 !text-white hover:!bg-black/80" onClick={() => setSize(full ? "normal" : "full")}>{full ? <Shrink /> : <Expand />}</IconBtn>
    </div>
  );
  if (full) return createPortal(
    <div data-theme="dark" data-video-full className="group/video fixed inset-0 z-[80] bg-black text-white" onDoubleClick={() => setSize("normal")}>
      <TrackVideo src={src} onError={onError} className="object-contain" />
      {buttons}
      <div className="absolute inset-x-0 bottom-0 z-10 px-8 pt-16 pb-5 bg-gradient-to-t from-black/80 to-transparent opacity-0 group-hover/video:opacity-100 focus-within:opacity-100 transition-opacity" onDoubleClick={(e) => e.stopPropagation()}>
        <Seek times="below" />
        <Transport big />
      </div>
    </div>, document.body);
  return (
    <div className="group/video absolute inset-0 rounded-3xl overflow-hidden bg-black" onDoubleClick={() => setSize("full")}>
      <TrackVideo src={src} onError={onError} className="object-contain" />
      {overlay}
      {buttons}
    </div>
  );
}

export function NowPlaying() {
  const open = useUI((s) => s.nowPlaying), setOpen = useUI((s) => s.setNowPlaying), lyricsOnly = useUI((s) => s.lyricsOnly), setLyricsOnly = useUI((s) => s.setLyricsOnly), openMenuAt = useUI((s) => s.openMenuAt);
  const t = useCurrent();
  const title = usePlayer((s) => s.queueTitle), sleep = usePlayer((s) => s.sleep);
  const [side, setSide] = useState<"lyrics" | "queue">("lyrics");
  const align = useSetting<string>("playerTextAlign"), underCover = useSetting<boolean>("lyricsUnderCover"), hideThumb = useSetting<boolean>("hidePlayerThumbnail"), mode = useSetting<string>("playerBackground");
  const dark = mode !== "solid";
  const canvas = useCanvas(open ? t : null);
  const video = useVideo(open ? t : null);
  const wantVideo = useSetting<boolean>("playerVideo");
  const [broken, setBroken] = useState<string | null>(null);
  const showVideo = !!video && wantVideo === true && !hideThumb && video !== broken;
  const [size, setSize] = useState<VideoSize>("normal");
  useEffect(() => { if (!open || !showVideo) setSize("normal"); }, [open, showVideo]);
  const big = showVideo && size === "big" && !lyricsOnly;
  const savedLyrics = useSetting<VideoLyrics>("videoLyrics");
  const videoLyrics: VideoLyrics = VIDEO_LYRICS.some(([k]) => k === savedLyrics) ? savedLyrics : "below";
  useLyricsStore((s) => s.version); // redesenha quando a letra chega
  useEffect(() => { if (big && t) void ensureLyrics(t); }, [big, t?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // as opções de linha atual precisam de letra com tempo; sem ela, o vídeo não escurece à toa
  const synced = big && !!t && !!getLyrics(t)?.synced;
  const overlay = synced && (videoLyrics === "dim" || videoLyrics === "blur") ? (
    <div data-video-lyrics={videoLyrics} className={cx("absolute inset-0 grid place-items-center px-10 pointer-events-none text-white animate-[fade_0.3s_ease]", videoLyrics === "blur" ? "bg-black/25 backdrop-blur-xl" : "bg-black/55")}>
      <LyricLineNow track={t!} wrap className="w-full text-center text-[clamp(1.2rem,3.4vh,2.1rem)] font-bold leading-snug" />
    </div>
  ) : null;
  return (
    <AnimatePresence>
      {open && t && (
        <motion.div key="np" initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={{ type: "spring", stiffness: 300, damping: 34, mass: 0.9 }}
          className="fixed inset-0 z-50 flex flex-col" data-theme={dark ? "dark" : undefined} style={dark ? { ["--h" as any]: t.hue, color: "var(--t1)" } : undefined}>
          <Backdrop t={t} />
          {/* topo */}
          <div data-tauri-drag-region className={cx("relative flex items-center gap-3 h-16 px-6 shrink-0", isNativeMac && "pl-24")}>
            <IconBtn label="Fechar (Esc)" onClick={() => setOpen(false)}><ChevronDown className="!size-6" /></IconBtn>
            <div className="flex-1 text-center min-w-0"><div className="text-t3 text-[0.72rem] font-semibold uppercase tracking-widest">Tocando de</div><div className="font-medium truncate">{title || albumOf(t)}</div></div>
            <IconBtn label="Transmitir" onClick={() => openDialog("cast")}><Cast /></IconBtn>
            <IconBtn label="Mais opções" onClick={(e) => openMenuAt(e.currentTarget, playerMenu(t))}><Ellipsis /></IconBtn>
            <WindowControls />
          </div>
          {/* corpo */}
          <div className="relative flex-1 min-h-0 flex items-stretch justify-center gap-[5vw] px-[6vw] pb-2">
            <AnimatePresence initial={false}>
              {!lyricsOnly && (
                <motion.div key="art" initial={{ opacity: 0, width: 0 }} animate={{ opacity: 1, width: "auto" }} exit={{ opacity: 0, width: 0 }} transition={{ type: "spring", stiffness: 260, damping: 32 }} className="flex flex-col justify-center min-w-0 shrink-0">
                  <div className={cx(big ? BIG_WIDTH[videoLyrics] : "w-[min(46vh,34vw)]", "transition-[width] duration-300", align === "center" && "text-center")}>
                    {/* o espaço fica reservado mesmo sem vídeo, para a capa não pular ao trocar de faixa */}
                    {!hideThumb && (
                      <div className={cx("flex justify-center items-center gap-2 mb-3", (!video || video === broken) && "invisible")}>
                        <Segmented id="np-media" value={showVideo ? "video" : "music"} onChange={(v) => setSetting("playerVideo", v === "video")} options={[["music", <><Music />Música</>], ["video", <><Video />Vídeo</>]]} />
                        {big && <Btn size="sm" variant="soft" icon={<MicVocal />} onClick={(e: React.MouseEvent<HTMLElement>) => openMenuAt(e.currentTarget, VIDEO_LYRICS.map(([k, label]) => ({ label, icon: k === videoLyrics ? <Check /> : <span />, onClick: () => setSetting("videoLyrics", k) })))}>Letra</Btn>}
                      </div>
                    )}
                    <AnimatePresence mode="popLayout" initial={false}>
                      <motion.div key={t.id} initial={{ opacity: 0, scale: 0.9, rotate: -2 }} animate={{ opacity: 1, scale: 1, rotate: 0 }} exit={{ opacity: 0, scale: 0.92 }} transition={{ type: "spring", stiffness: 260, damping: 26 }}>
                        {hideThumb ? <div className="w-full aspect-square rounded-3xl bg-white/8 grid place-items-center"><AudioLines className="size-24 text-accent" /></div>
                          : <motion.div animate={{ scale: 1 }} className="relative">{big ? <div className="w-full aspect-video" /> : <Cover hue={t.hue} seed={t.seed} src={t.art} hires className="w-full rounded-3xl shadow-2xl shadow-black/50" />}
                            {canvas && !showVideo && <video key={canvas} src={canvas} autoPlay loop muted playsInline data-canvas className="absolute inset-0 size-full rounded-3xl object-cover animate-[fade_0.6s_ease]" />}
                            {showVideo && <VideoStage key={video} overlay={overlay} src={video} size={size} setSize={setSize} onError={() => { setBroken(video); toast("Não foi possível carregar o vídeo desta música"); }} />}</motion.div>}
                      </motion.div>
                    </AnimatePresence>
                    {underCover && !big && <LyricLineNow track={t} className="mt-5 h-7 text-[1.05rem] font-semibold text-t2" />}
                    {synced && videoLyrics === "below" && <div data-video-lyrics="below"><LyricLineNow track={t} wrap className="mt-3 text-center text-[1.2rem] font-semibold leading-snug text-t1" /></div>}
                    <div className={cx("mt-4 flex items-center gap-3", align === "center" && "justify-center")}>
                      <div className="min-w-0 flex-1">
                        <button className="block max-w-full truncate text-[1.7rem] font-bold tracking-tight hover:underline leading-tight" onClick={() => nav(`album/${t.albumId}`)} onDoubleClick={() => { copyText(t.title); toast("Título copiado"); }}>{t.title}</button>
                        <div className="flex items-center gap-2 text-t2 text-[1.05rem] min-w-0" style={{ justifyContent: align === "center" ? "center" : undefined }}>{t.explicit && <Explicit />}<button className="truncate hover:underline" onClick={() => nav(`artist/${t.artistId}`)}>{artistOf(t)}</button></div>
                      </div>
                      <IconBtn label="Compartilhar" size={42} className="bg-white/8" onClick={() => openDialog("share", { title: t.title, kind: "track", id: t.id })}><Share2 /></IconBtn>
                      <div className="rounded-full bg-white/8"><LikeBtn id={t.id} size={42} /></div>
                    </div>
                    {!(big && videoLyrics === "below") && <div className="mt-3"><QualityBadge t={t} /></div>}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            <div className={cx("flex flex-col min-w-0 min-h-0", lyricsOnly ? "w-[min(60rem,84vw)]" : "w-[min(36rem,40vw)] max-[900px]:hidden", big && (videoLyrics === "side" ? "!w-[min(26rem,27vw)]" : "hidden"))}>
              {!lyricsOnly && (
                <div className="flex items-center gap-2 pt-1 pb-2 shrink-0">
                  <Segmented id="np-side" value={side} onChange={setSide} options={[["lyrics", <><MicVocal />Letra</>], ["queue", <><ListMusic />Fila</>]]} />
                  <div className="flex-1" />
                  {side === "lyrics" && <LyricsMenuButton track={t} size={34} />}
                </div>
              )}
              {side === "lyrics" || lyricsOnly ? <LyricsView track={t} scale={lyricsOnly ? 1.5 : 1.08} className="flex-1" /> : <div className="flex-1 min-h-0 flex flex-col -mx-3"><QueuePanel /></div>}
            </div>
          </div>
          {/* controles */}
          <div className="relative shrink-0 px-[6vw] pb-7 pt-2">
            <div className="max-w-[60rem] mx-auto">
              <Seek times="below" />
              <div className="grid grid-cols-[1fr_auto_1fr] items-center mt-1">
                <div className="flex items-center gap-1">
                  <IconBtn label="Timer de sono" active={!!sleep} size={40} onClick={(e) => openMenuAt(e.currentTarget, sleepMenu())}><Moon /></IconBtn>
                  <IconBtn label="Velocidade e tom" size={40} onClick={() => openDialog("tempo")}><Gauge /></IconBtn>
                  <IconBtn label="Equalizador" size={40} onClick={() => nav("equalizer")}><SlidersHorizontal /></IconBtn>
                </div>
                <Transport big />
                <div className="flex items-center justify-end gap-1">
                  <Volume />
                  <IconBtn label={lyricsOnly ? "Mostrar capa" : "Só a letra"} active={lyricsOnly} size={40} onClick={() => setLyricsOnly(!lyricsOnly)}>{lyricsOnly ? <Minimize2 /> : <Maximize2 />}</IconBtn>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
export { Spinner, Badge };
