import { useEffect, useRef, useState } from "react";
import { Expand, Heart, ListMusic, Maximize2, Mic2, Pause, Play, Repeat, Repeat1, Shrink, Shuffle, SkipBack, SkipForward, X } from "lucide-react";
import { coverBg, Cover, Explicit, IconBtn } from "../components/ui";
import { closeThisWindow, currentWindow, emitEvent, invoke, onEvent } from "../lib/native";
import type { Snap } from "../lib/bridge";
import { cx, fmtTime } from "../lib/util";

/** Conteúdo da janela do mini-player. Não tem estado próprio: reflete o que a janela principal envia. */
export default function Mini() {
  const [s, setS] = useState<Snap | null>(null);
  const [anchor, setAnchor] = useState({ pos: 0, at: Date.now() });
  const [, tick] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  // Expandido (≈4:5): capa grande, Fila e Letra no lugar da capa. O modo e a aba ficam guardados para a próxima abertura.
  const [expanded, setExpanded] = useState(() => localStorage.getItem("mm-mini-expanded") === "1");
  const [detail, setDetail] = useState<"cover" | "queue" | "lyrics">("cover");
  const resize = async (big: boolean) => {
    const w = await currentWindow(); const { LogicalSize } = await import("@tauri-apps/api/dpi");
    await w.setSize(big ? new LogicalSize(360, 450) : new LogicalSize(380, 132));
  };
  const setMode = (big: boolean) => {
    setExpanded(big); localStorage.setItem("mm-mini-expanded", big ? "1" : "0");
    const d = big ? detail : "cover"; setDetail(d); emitEvent("mm:cmd", { type: "detail", value: d === "queue" ? 1 : d === "lyrics" ? 2 : 0 });
    void resize(big);
  };
  const pickDetail = (d: "queue" | "lyrics") => { const n = detail === d ? "cover" : d; setDetail(n); emitEvent("mm:cmd", { type: "detail", value: n === "queue" ? 1 : n === "lyrics" ? 2 : 0 }); };
  useEffect(() => { if (expanded) void resize(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    document.documentElement.dataset.theme = "dark";
    let off: (() => void) | undefined; let dead = false;
    onEvent<Snap | null>("mm:state", (p) => { setS(p); setAnchor({ pos: p?.position ?? 0, at: Date.now() }); }).then((o) => (dead ? o() : (off = o)));
    emitEvent("mm:hello");
    const t = setInterval(() => tick((x) => x + 1), 250);
    return () => { dead = true; off?.(); clearInterval(t); };
  }, []);
  useEffect(() => { if (s) document.documentElement.style.setProperty("--h", String(s.hue)); }, [s?.hue]);

  const cmd = (type: string, value?: number) => emitEvent("mm:cmd", { type, value });
  const pos = s ? Math.min(s.duration, s.playing ? anchor.pos + ((Date.now() - anchor.at) / 1000) * s.speed : anchor.pos) : 0;
  const seek = (e: React.MouseEvent) => { if (!s || !bar.current) return; const r = bar.current.getBoundingClientRect(); cmd("seek", Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * s.duration); };

  if (!s) return (
    <div data-tauri-drag-region className="h-screen grid place-items-center bg-bg text-t3 text-[0.9rem] relative">
      Nada tocando
      <IconBtn label="Fechar" size={28} className="absolute top-2 right-2" onClick={closeThisWindow}><X /></IconBtn>
    </div>
  );
  if (expanded) return <ExpandedMini s={s} pos={pos} detail={detail} pickDetail={pickDetail} collapse={() => setMode(false)} cmd={cmd} seek={seek} bar={bar} />;
  return (
    <div data-tauri-drag-region className="relative h-screen w-screen overflow-hidden bg-bg text-t1 flex items-center gap-3.5 px-3.5 cursor-default">
      <div className="absolute inset-0 opacity-60 blur-2xl scale-150 pointer-events-none transition-[background] duration-700" style={{ background: s.art ? `center / cover url("${s.art}")` : coverBg(s.hue, s.seed) }} />
      <div className="absolute inset-0 bg-black/55 pointer-events-none" />
      <Cover hue={s.hue} seed={s.seed} src={s.art} className="relative size-[92px] rounded-xl shadow-xl shadow-black/40" />
      <div data-tauri-drag-region className="relative flex-1 min-w-0 h-[92px] flex flex-col justify-between">
        <div data-tauri-drag-region className="flex items-start gap-1">
          <div data-tauri-drag-region className="flex-1 min-w-0 pt-0.5">
            <div data-tauri-drag-region className="truncate font-semibold leading-tight">{s.title}</div>
            <div data-tauri-drag-region className="truncate text-t2 text-[0.82rem] flex items-center gap-1.5">{s.explicit && <Explicit />}{s.artist}</div>
          </div>
          <IconBtn label="Expandir" size={26} className="-mt-0.5" onClick={() => setMode(true)}><Expand /></IconBtn>
          <IconBtn label="Abrir o MetroMusic" size={26} className="-mt-0.5" onClick={() => invoke("show_main_window")}><Maximize2 /></IconBtn>
          <IconBtn label="Fechar" size={26} className="-mt-0.5 -mr-1" onClick={closeThisWindow}><X /></IconBtn>
        </div>
        <div className="flex items-center justify-between -ml-1.5">
          <IconBtn label={s.liked ? "Remover curtida" : "Curtir"} size={30} active={s.liked} onClick={() => cmd("like")}><Heart fill={s.liked ? "currentColor" : "none"} /></IconBtn>
          <div className="flex items-center gap-1">
            <IconBtn label="Anterior" size={32} className="!text-t1" onClick={() => cmd("prev")}><SkipBack fill="currentColor" /></IconBtn>
            <button aria-label={s.playing ? "Pausar" : "Tocar"} onClick={() => cmd("toggle")} className="size-9 rounded-full bg-t1 text-bg grid place-items-center hover:scale-105 active:scale-95 transition-transform">
              {s.playing ? <Pause className="size-4" fill="currentColor" strokeWidth={0} /> : <Play className="size-4 ml-0.5" fill="currentColor" strokeWidth={0} />}
            </button>
            <IconBtn label="Próxima" size={32} className="!text-t1" onClick={() => cmd("next")}><SkipForward fill="currentColor" /></IconBtn>
          </div>
          <span className="w-[30px]" />
        </div>
        <div className="flex items-center gap-2 text-[0.7rem] tnum text-t2">
          <span className="w-8 text-right">{fmtTime(pos)}</span>
          <div ref={bar} role="slider" aria-label="Posição" aria-valuenow={Math.round(pos)} aria-valuemax={s.duration} onClick={seek} className="group flex-1 h-4 flex items-center cursor-pointer">
            <div className="relative w-full h-1 group-hover:h-1.5 rounded-full bg-t1/20 transition-[height]"><div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${s.duration ? (pos / s.duration) * 100 : 0}%` }} /></div>
          </div>
          <span className="w-8">{fmtTime(s.duration)}</span>
        </div>
      </div>
    </div>
  );
}

/** Mini-player expandido (360×450): topo com Fila/Letra, conteúdo central (capa, fila ou letra), título, progresso e controles. */
function ExpandedMini({ s, pos, detail, pickDetail, collapse, cmd, seek, bar }: {
  s: Snap; pos: number; detail: "cover" | "queue" | "lyrics"; pickDetail: (d: "queue" | "lyrics") => void; collapse: () => void;
  cmd: (t: string, v?: number) => void; seek: (e: React.MouseEvent) => void; bar: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <div data-tauri-drag-region className="relative h-screen w-screen overflow-hidden bg-bg text-t1 flex flex-col px-4 pt-2.5 pb-3.5 cursor-default">
      <div className="absolute inset-0 opacity-60 blur-2xl scale-150 pointer-events-none transition-[background] duration-700" style={{ background: s.art ? `center / cover url("${s.art}")` : coverBg(s.hue, s.seed) }} />
      <div className="absolute inset-0 bg-black/60 pointer-events-none" />
      <div data-tauri-drag-region className="relative flex items-center gap-1 h-8 shrink-0">
        <IconBtn label="Fila" size={30} active={detail === "queue"} onClick={() => pickDetail("queue")}><ListMusic /></IconBtn>
        <IconBtn label="Letra" size={30} active={detail === "lyrics"} onClick={() => pickDetail("lyrics")}><Mic2 /></IconBtn>
        <div data-tauri-drag-region className="flex-1 h-full" />
        <IconBtn label="Abrir o MetroMusic" size={28} onClick={() => invoke("show_main_window")}><Maximize2 /></IconBtn>
        <IconBtn label="Recolher" size={28} onClick={collapse}><Shrink /></IconBtn>
        <IconBtn label="Fechar" size={28} onClick={closeThisWindow}><X /></IconBtn>
      </div>
      <div className="relative flex-1 min-h-0 mt-2 grid place-items-center">
        {detail === "cover" && <Cover hue={s.hue} seed={s.seed} src={s.art} className="aspect-square h-full max-h-[268px] rounded-2xl shadow-2xl shadow-black/50" />}
        {detail === "queue" && <MiniQueue s={s} cmd={cmd} />}
        {detail === "lyrics" && <MiniLyrics s={s} pos={pos} cmd={cmd} />}
      </div>
      <div data-tauri-drag-region className="relative mt-2.5 flex items-center gap-2">
        <div data-tauri-drag-region className="min-w-0 flex-1">
          <div data-tauri-drag-region className="truncate font-semibold text-[1.02rem] leading-tight">{s.title}</div>
          <div data-tauri-drag-region className="truncate text-t2 text-[0.84rem] flex items-center gap-1.5">{s.explicit && <Explicit />}{s.artist}</div>
        </div>
        <IconBtn label={s.liked ? "Remover curtida" : "Curtir"} size={34} active={s.liked} onClick={() => cmd("like")}><Heart fill={s.liked ? "currentColor" : "none"} /></IconBtn>
      </div>
      <div className="relative mt-1.5 flex items-center gap-2 text-[0.7rem] tnum text-t2">
        <span className="w-8 text-right">{fmtTime(pos)}</span>
        <div ref={bar} role="slider" aria-label="Posição" aria-valuenow={Math.round(pos)} aria-valuemax={s.duration} onClick={seek} className="group flex-1 h-4 flex items-center cursor-pointer">
          <div className="relative w-full h-1 group-hover:h-1.5 rounded-full bg-t1/20 transition-[height]"><div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${s.duration ? (pos / s.duration) * 100 : 0}%` }} /></div>
        </div>
        <span className="w-8">{fmtTime(s.duration)}</span>
      </div>
      <div className="relative mt-1 flex items-center justify-between px-2">
        <IconBtn label="Aleatório" size={34} active={s.shuffle} onClick={() => cmd("shuffle")}><Shuffle /></IconBtn>
        <IconBtn label="Anterior" size={40} className="!text-t1" onClick={() => cmd("prev")}><SkipBack fill="currentColor" /></IconBtn>
        <button aria-label={s.playing ? "Pausar" : "Tocar"} onClick={() => cmd("toggle")} className="size-12 rounded-full bg-t1 text-bg grid place-items-center hover:scale-105 active:scale-95 transition-transform">
          {s.playing ? <Pause className="size-5" fill="currentColor" strokeWidth={0} /> : <Play className="size-5 ml-0.5" fill="currentColor" strokeWidth={0} />}
        </button>
        <IconBtn label="Próxima" size={40} className="!text-t1" onClick={() => cmd("next")}><SkipForward fill="currentColor" /></IconBtn>
        <IconBtn label={s.repeat === "one" ? "Repetir uma" : s.repeat === "all" ? "Repetir a fila" : "Repetir"} size={34} active={s.repeat !== "off"} onClick={() => cmd("repeat")}>{s.repeat === "one" ? <Repeat1 /> : <Repeat />}</IconBtn>
      </div>
    </div>
  );
}

function MiniQueue({ s, cmd }: { s: Snap; cmd: (t: string, v?: number) => void }) {
  const up = s.up ?? [];
  if (!up.length) return <div className="text-t3 text-[0.88rem] text-center px-6">A fila acabou. Músicas parecidas entram quando esta terminar.</div>;
  return (
    <div className="absolute inset-0 overflow-y-auto rounded-xl bg-black/25 p-1.5">
      <div className="px-2 pb-1 text-t3 text-[0.7rem] font-semibold uppercase tracking-widest">A seguir</div>
      {up.map((q) => (
        <button key={q.i} onClick={() => cmd("jump", q.i)} className="w-full flex items-center gap-2.5 p-1.5 rounded-lg hover:bg-t1/10 text-left">
          <Cover hue={q.hue} seed={q.seed} src={q.art} className="size-9 rounded-md shrink-0" />
          <div className="min-w-0"><div className="truncate text-[0.86rem] font-medium">{q.title}</div><div className="truncate text-t3 text-[0.76rem]">{q.artist}</div></div>
        </button>
      ))}
    </div>
  );
}

function MiniLyrics({ s, pos, cmd }: { s: Snap; pos: number; cmd: (t: string, v?: number) => void }) {
  const l = s.lyrics; const box = useRef<HTMLDivElement>(null);
  const active = l?.synced ? l.lines.reduce((a, x, i) => (x.t <= pos + 0.15 ? i : a), -1) : -1;
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    if (el && box.current) box.current.scrollTo({ top: el.offsetTop - box.current.clientHeight / 2 + el.clientHeight / 2, behavior: "smooth" });
  }, [active]);
  if (!l || l.state === "loading") return <div className="text-t3 text-[0.88rem]">Buscando a letra…</div>;
  if (l.state === "none" || !l.lines.length) return <div className="text-t3 text-[0.88rem] text-center px-6">Sem letra para esta música.</div>;
  return (
    <div ref={box} className="absolute inset-0 overflow-y-auto rounded-xl bg-black/25 px-4 py-[40%] text-center">
      {l.lines.map((x, i) => (
        <div key={i} data-i={i} onClick={() => l.synced && cmd("seek", Math.max(0, x.t))}
          className={cx("py-1 text-[1.02rem] font-semibold leading-snug transition-[opacity,transform] duration-300", l.synced && "cursor-pointer", !l.synced || i === active ? "opacity-100" : "opacity-40 hover:opacity-70", i === active && "scale-[1.03]")}>
          {x.text || "♪"}
        </div>
      ))}
    </div>
  );
}
