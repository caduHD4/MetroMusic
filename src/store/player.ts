import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { getTrack, registerTrack, sample, songs, type ExtInfo, type SourceId, type Track } from "../lib/catalog";
import { useLib } from "./library";
import { backend, engine } from "../lib/engine";
import { onEvent } from "../lib/native";
import { getSetting, useSettings } from "./settings";
import { liveBitrate } from "../lib/liveBitrate";
import { toast } from "./ui";

// Reprodução. Faixas reais (com `ext`) tocam pelo backend: posição, estado, fim e erro chegam como
// eventos `audio:*`. As faixas de demonstração continuam no simulador (`tick`), que também é o
// que roda fora do Tauri.

/** Ordem dos estilos do Automix = número que o motor recebe (1 + posição). */
const AUTOMIX_STYLES = ["fade", "quick", "bass", "filter", "vocal", "punch", "ethereal", "auto"];
export type Repeat = "off" | "all" | "one";
interface Sleep { endsAt?: number; endOfSong?: boolean }

export interface EngineInfo { key: string; source: string; codec: string; bitrate: number }

interface Player {
  engineToken: number; info: EngineInfo | null;
  trackEnded: () => void;
  queue: string[]; index: number; position: number; playing: boolean; buffering: boolean; error: string | null;
  shuffle: boolean; repeat: Repeat; volume: number; muted: boolean; speed: number; pitch: number;
  queueTitle: string; unshuffled: string[] | null; sleep: Sleep | null; sourceOverride: Record<string, ExtInfo>;
  radioOf: string | null;
  /** `start`: índice na lista. `opts.paused`: carrega a faixa mas não toca (o "Ouvir junto" espera o anfitrião); `opts.at`: segundo inicial. */
  play: (ids: string[], start?: number, title?: string, opts?: { shuffle?: boolean; paused?: boolean; at?: number }) => void;
  playNext: (ids: string[]) => void; addToQueue: (ids: string[]) => void;
  toggle: () => void; next: (auto?: boolean) => void; prev: () => void; seek: (s: number) => void; jump: (i: number) => void;
  remove: (i: number) => void; reorder: (ids: string[]) => void; clearUpcoming: () => void;
  toggleShuffle: () => void; cycleRepeat: () => void; setVolume: (v: number) => void; toggleMute: () => void;
  setSpeed: (v: number) => void; setPitch: (v: number) => void; setSleep: (s: Sleep | null) => void;
  setSource: (trackId: string, src: ExtInfo | null) => void; startRadio: (trackId: string) => void;
  setError: (e: string | null, opts?: { manual?: boolean }) => void; tick: (dt: number) => void;
}

let bufferTimer: ReturnType<typeof setTimeout> | undefined;

/** A posição muda várias vezes por segundo; gravar no disco a cada vez trava a interface. Agrupa em 1 s. */
const slowStorage = (() => {
  let timer: ReturnType<typeof setTimeout> | undefined; let pending: [string, string] | null = null;
  const flush = () => { if (pending) { try { localStorage.setItem(pending[0], pending[1]); } catch { /* sem espaço */ } pending = null; } };
  if (typeof window !== "undefined") { window.addEventListener("beforeunload", flush); window.addEventListener("pagehide", flush); }
  return {
    getItem: (n: string) => localStorage.getItem(n),
    setItem: (n: string, v: string) => { pending = [n, v]; clearTimeout(timer); timer = setTimeout(flush, 1000); },
    removeItem: (n: string) => localStorage.removeItem(n),
  };
})();
const shuffled = (ids: string[]) => { const a = [...ids]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/** Falhas seguidas ao pular automaticamente; zera quando uma faixa toca de verdade. */
let errorStreak = 0;

/**
 * Faixa que o motor de áudio realmente tem carregada. Ao abrir o app a fila é restaurada do disco, mas o motor
 * está vazio: "retomar" nesse estado não toca nada. O mesmo vale depois que a faixa termina (o motor fica no fim).
 */
let loadedId: string | null = null;
/** Recarrega a faixa atual numa posição (ligado dentro do store). Usado quando o dispositivo de saída muda de taxa. */
let restart: (at: number, paused: boolean) => void = () => {};

export const usePlayer = create<Player>()(
  persist(
    (set, get) => {
      /** Faixa real (do backend) ou `undefined` para as de demonstração. */
      const real = (id?: string) => { const t = id ? getTrack(id) : undefined; return backend && t?.ext ? t : undefined; };
      let sleepFade = 1; // 1 = volume normal; cai a 0 no último minuto do timer de sono
      const syncVolume = () => { const s = get(); engine.setVolume(s.muted ? 0 : s.volume * sleepFade); };
      /** Troca de faixa: registra no histórico e começa a tocar (no backend ou no simulador). */
      restart = (at, paused) => started({}, at, paused);
      const started = (extra: Partial<Player> = {}, start = 0, paused = false) => {
        set({ position: start, playing: !paused, buffering: true, error: null, info: null, ...extra });
        clearTimeout(bufferTimer);
        const id = get().queue[get().index];
        const t = real(id);
        loadedId = t ? id! : null;
        if (t) {
          engine.play(playableExt(id!)!, start, !paused)
            .then((token) => { if (token && token > get().engineToken) set({ engineToken: token }); })
            .catch((e) => get().setError(String(e)));
        } else if (backend) {
          // no app nativo só toca faixa real: sem ela, para o motor e trata como erro (pula para a próxima, se a opção estiver ligada)
          engine.stop();
          get().setError("Esta música não está disponível neste app");
        } else {
          bufferTimer = setTimeout(() => set({ buffering: false }), 450);
        }
      };
      /** Faixa do YouTube que serve de ponto de partida da rádio: a própria, ou (para SoundCloud, Deezer, Spotify, arquivo local) a melhor busca por título e artista. */
      const ytSeeds = new Map<string, string | null>();
      const ytSeedOf = async (t: Track): Promise<string | null> => {
        const e = t.ext; if (!e || !backend) return null;
        if (e.provider === "youtube") return e.id;
        if (ytSeeds.has(t.id)) return ytSeeds.get(t.id)!;
        const found = (await engine.search("youtube", `${e.title} ${e.artists[0] ?? ""}`.trim(), 1).catch(() => null)) ?? [];
        const id = found[0]?.id ?? null; ytSeeds.set(t.id, id); return id;
      };
      const similar = (seedId: string, n = 15) => {
        if (backend) return []; // no app nativo o catálogo de demonstração não toca: sem rádio real, nada é acrescentado
        const t = getTrack(seedId); const inQueue = new Set(get().queue);
        const pool = songs.filter((s) => !inQueue.has(s.id));
        const same = pool.filter((s) => s.artistId === t?.artistId);
        return [...sample(same, 3, Date.now()), ...sample(pool, n, Date.now() + 1)].slice(0, n).map((s) => s.id);
      };
      /** Mistura faixas parecidas (rádio da faixa atual) em posições aleatórias do que ainda vai tocar. */
      const mixSimilar = () => {
        const s0 = get(); const cur = real(s0.queue[s0.index]); const want = Math.min(15, Math.ceil(s0.queue.length / 4));
        const insert = (ids: string[]) => {
          const s = get(); const have = new Set(s.queue);
          const fresh = ids.filter((i) => !have.has(i)).slice(0, want);
          if (!fresh.length || s.queue[s.index] !== s0.queue[s0.index]) return;
          const q = [...s.queue];
          for (const id of fresh) q.splice(s.index + 1 + Math.floor(Math.random() * (q.length - s.index)), 0, id);
          set({ queue: q });
        };
        if (cur) ytSeedOf(cur).then((seed) => (seed ? engine.ytRadio(seed) : [])).then((list) => insert((list ?? []).map((t) => registerTrack(t).id))).catch(() => {});
        else insert(similar(s0.queue[s0.index], want));
      };
      return {
        engineToken: 0, info: null,
        trackEnded: () => {
          const s = get();
          loadedId = null; // o motor parou no fim da faixa: tocar de novo exige carregá-la outra vez
          if (s.sleep?.endOfSong) { sleepFade = 1; syncVolume(); toast("Timer de sono: reprodução pausada"); if (real(s.queue[s.index])) engine.pause(); return set({ playing: false, sleep: null, position: 0 }); }
          if (s.repeat === "one") return started();
          if (!getSetting("autoplay")) return set({ playing: false, position: 0 });
          s.next(true);
        },
        queue: [], index: 0, position: 0, playing: false, buffering: false, error: null,
        shuffle: false, repeat: "off", volume: 0.8, muted: false, speed: 1, pitch: 0,
        queueTitle: "", unshuffled: null, sleep: null, sourceOverride: {}, radioOf: null,

        play: (ids, start = 0, title = "", opts) => {
          if (!ids.length) return;
          const wantShuffle = opts?.shuffle ?? (getSetting("persistentShuffle") ? get().shuffle : false);
          if (wantShuffle) {
            const first = opts?.shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[start];
            set({ queue: [first, ...shuffled(ids.filter((i) => i !== first))], unshuffled: ids, index: 0, shuffle: true, queueTitle: title, radioOf: null });
          } else set({ queue: ids, index: start, unshuffled: null, shuffle: false, queueTitle: title, radioOf: null });
          started({}, opts?.at ?? 0, !!opts?.paused);
          // "Embaralhar a playlist primeiro" desligado: o conteúdo semelhante entra no meio do aleatório, sem esperar a lista acabar
          if (wantShuffle && !getSetting("shufflePlaylistFirst") && getSetting("autoLoadMore") && getSetting("similarContent")) mixSimilar();
        },
        playNext: (ids) => {
          const s = get();
          if (!s.queue.length) return s.play(ids);
          const cur = s.queue[s.index];
          const rest = getSetting("preventDuplicates") ? s.queue.filter((q) => q === cur || !ids.includes(q)) : s.queue;
          const at = rest.indexOf(cur) + 1;
          set({ queue: [...rest.slice(0, at), ...ids.filter((i) => i !== cur), ...rest.slice(at)], index: at - 1 });
          toast(ids.length > 1 ? `${ids.length} músicas tocam a seguir` : "Toca a seguir");
        },
        addToQueue: (ids) => {
          const s = get();
          if (!s.queue.length) return s.play(ids);
          const cur = s.queue[s.index];
          const rest = getSetting("preventDuplicates") ? s.queue.filter((q) => q === cur || !ids.includes(q)) : s.queue;
          set({ queue: [...rest, ...ids.filter((i) => i !== cur)], index: rest.indexOf(cur) });
          toast(ids.length > 1 ? `${ids.length} músicas adicionadas à fila` : "Adicionada à fila");
        },
        toggle: () => {
          const s = get(); if (!s.queue.length) return;
          const t = real(s.queue[s.index]);
          if (s.error) return t ? s.jump(s.index) : set({ error: null, playing: true });
          // fila restaurada ao abrir o app (ou faixa que já acabou): o motor não tem nada para retomar, então carrega a faixa
          // (a partir de onde parou, se for o caso) em vez de só "despausar" um motor vazio.
          if (t && !s.playing && loadedId !== s.queue[s.index]) {
            const dur = getTrack(s.queue[s.index])?.duration ?? 0;
            return started({}, s.position > 1 && (!dur || s.position < dur - 2) ? s.position : 0);
          }
          if (t) { if (s.playing) engine.pause(); else engine.resume(); }
          set({ playing: !s.playing });
        },
        next: (auto = false) => {
          const s = get(); if (!s.queue.length) return;
          if (s.index < s.queue.length - 1) return started({ index: s.index + 1 });
          if (s.repeat === "all" && (getSetting("noLoadMoreOnRepeat") || !(getSetting("autoLoadMore") && getSetting("similarContent")))) return started({ index: 0 });
          if (getSetting("autoLoadMore") && getSetting("similarContent")) {
            // Faixa do YouTube Music: a continuação é a rádio real dela.
            const cur = real(s.queue[s.index]);
            if (cur) {
              ytSeedOf(cur).then((seed) => { if (!seed) throw new Error("sem rádio"); return engine.ytRadio(seed); }).then((list) => {
                const have = new Set(get().queue);
                const ids = (list ?? []).map((t) => registerTrack(t).id).filter((i) => !have.has(i));
                if (!ids.length) throw new Error("rádio sem novidades");
                set({ queue: [...get().queue, ...ids] });
                started({ index: s.index + 1 });
              }).catch(() => { if (auto) set({ playing: false, position: 0 }); });
              return;
            }
            const more = similar(s.queue[s.index]);
            if (more.length) { set({ queue: [...s.queue, ...more] }); return started({ index: s.index + 1 }); }
          }
          if (auto) set({ playing: false, position: 0 });
        },
        prev: () => { const s = get(); if (s.position > 3 || s.index === 0) return set({ position: 0 }); started({ index: s.index - 1 }); },
        seek: (position) => {
          if (!Number.isFinite(position)) return; // NaN chegaria ao motor como null e a busca falharia calada
          const id = get().queue[get().index]; const t = getTrack(id);
          const to = Math.max(0, Math.min(position, (t?.duration || position + 1) - 0.5));
          set({ position: to });
          if (real(id)) engine.seek(to);
        },
        jump: (i) => started({ index: i }),
        remove: (i) => { const s = get(); if (i === s.index) return; set({ queue: s.queue.filter((_, k) => k !== i), index: i < s.index ? s.index - 1 : s.index }); },
        reorder: (ids) => { const cur = get().queue[get().index]; set({ queue: ids, index: Math.max(0, ids.indexOf(cur)) }); },
        clearUpcoming: () => set((s) => ({ queue: s.queue.slice(0, s.index + 1) })),
        toggleShuffle: () => {
          const s = get(); const cur = s.queue[s.index];
          if (!s.shuffle) set({ shuffle: true, unshuffled: s.queue, queue: [...s.queue.slice(0, s.index + 1), ...shuffled(s.queue.slice(s.index + 1))] });
          else { const q = s.unshuffled?.filter((i) => s.queue.includes(i)) ?? s.queue; set({ shuffle: false, unshuffled: null, queue: q, index: Math.max(0, q.indexOf(cur)) }); }
        },
        cycleRepeat: () => set((s) => ({ repeat: s.repeat === "off" ? "all" : s.repeat === "all" ? "one" : "off" })),
        setVolume: (volume) => { set({ volume: Math.max(0, Math.min(1, volume)), muted: false }); syncVolume(); },
        toggleMute: () => { set((s) => ({ muted: !s.muted })); syncVolume(); },
        setSpeed: (speed) => { set({ speed }); engine.setSpeed(speed); }, setPitch: (pitch) => set({ pitch }),
        setSleep: (sleep) => { set({ sleep }); if (!sleep?.endsAt && sleepFade !== 1) { sleepFade = 1; syncVolume(); } },
        setSource: (trackId, src) => {
          const wasCurrent = get().queue[get().index] === trackId, at = get().position;
          set((s) => { const o = { ...s.sourceOverride }; if (src) o[trackId] = src; else delete o[trackId]; return { sourceOverride: o, buffering: wasCurrent }; });
          clearTimeout(bufferTimer);
          const ext = playableExt(trackId);
          if (wasCurrent && backend && ext) {
            // está tocando: troca a fonte agora, na posição em que estava
            engine.play(ext, at).then((token) => { if (token && token > get().engineToken) set({ engineToken: token }); }).catch((e) => get().setError(String(e), { manual: true }));
          } else bufferTimer = setTimeout(() => set({ buffering: false }), 600);
          syncNext(); syncPrecache();
        },
        startRadio: (trackId) => {
          const t = getTrack(trackId); if (!t) return;
          toast("Iniciando rádio…");
          if (t.ext) {
            if (!backend) return toast("A rádio só está disponível no app");
            ytSeedOf(t).then((seed) => { if (!seed) throw new Error("não achei a música no YouTube Music"); return engine.ytRadio(seed); }).then((list) => {
              const ids = (list ?? []).map((x) => registerTrack(x).id).filter((i) => i !== trackId);
              set({ queue: [trackId, ...ids], index: 0, unshuffled: null, shuffle: false, queueTitle: `Rádio de ${t.title}`, radioOf: trackId });
              started();
            }).catch((e) => toast(`Não foi possível iniciar a rádio: ${e}`));
            return;
          }
          set({ queue: [trackId], index: 0, unshuffled: null, shuffle: false, queueTitle: `Rádio de ${t.title}`, radioOf: trackId });
          set({ queue: [trackId, ...similar(trackId, 24)] });
          started();
        },
        setError: (error, opts) => {
          if (error) loadedId = null;
          set({ error, playing: false, buffering: false });
          if (!error || opts?.manual) { errorStreak = 0; return; }
          // Falha da faixa: por padrão pula para a próxima; o modo de depuração e o "perguntar antes" param aqui.
          if (!getSetting("autoSkipOnError") || getSetting("stopOnProviderError") || getSetting("expConfirmSkip")) return;
          const s = get();
          if (s.index >= s.queue.length - 1 || ++errorStreak > 5) { errorStreak = 0; return; }
          toast("Não consegui tocar esta faixa; indo para a próxima");
          setTimeout(() => get().next(), 600);
        },
        tick: (dt) => {
          const s = get();
          if (!s.playing || s.buffering || s.error) return;
          if (s.sleep?.endsAt) {
            const left = s.sleep.endsAt - Date.now();
            if (left <= 0) {
              // "Esperar a música atual terminar": o timer vira "no fim da faixa" em vez de cortar no meio
              if (getSetting("sleepStopAfterSong")) { set({ sleep: { endOfSong: true } }); sleepFade = 1; syncVolume(); return; }
              sleepFade = 1; syncVolume();
              toast("Timer de sono: reprodução pausada"); if (real(s.queue[s.index])) engine.pause(); return set({ playing: false, sleep: null });
            }
            const f = getSetting("sleepFadeOut") && left < 60000 ? Math.max(0, left / 60000) : 1;
            if (Math.abs(f - sleepFade) > 0.02) { sleepFade = f; syncVolume(); }
          }
          const t = getTrack(s.queue[s.index]); if (!t) return;
          if (real(t.id)) return; // a posição de faixas reais vem do motor, por evento
          const position = s.position + dt * s.speed;
          if (position < t.duration) return set({ position });
          s.trackEnded();
        },
      };
    },
    {
      name: "metromusic-player-v1",
      storage: createJSONStorage(() => slowStorage),
      partialize: (s) => ({ queue: s.queue, index: s.index, position: s.position, shuffle: s.shuffle, repeat: s.repeat, volume: s.volume, muted: s.muted, queueTitle: s.queueTitle, speed: s.speed, pitch: s.pitch }) as any,
    },
  ),
);

export const useCurrent = (): Track | undefined => usePlayer((s) => getTrack(s.queue[s.index]));
export const currentTrack = () => { const s = usePlayer.getState(); return getTrack(s.queue[s.index]); };
/** Provedor efetivo da faixa, considerando a escolha manual de fonte. */
export const useProvider = (t?: Track) => usePlayer((s): SourceId | undefined => { if (!t) return undefined; const p = s.sourceOverride[t.id]?.provider; return !p ? t.provider : p === "local" ? "offline" : p; });

/** O que o motor deve tocar para a faixa: a fonte escolhida pelo usuário ou a original. */
export const playableExt = (id: string): ExtInfo | undefined => {
  const chosen = usePlayer.getState().sourceOverride[id];
  if (chosen) return chosen;
  const ext = getTrack(id)?.ext;
  // música baixada: toca o arquivo do disco (funciona sem internet)
  const file = useLib.getState().downloadPaths[id];
  return file && ext ? { ...ext, provider: "local", id: file } : ext;
};

// ───────── Backend: pré-cache, cache e eventos de áudio

let precacheTimer: ReturnType<typeof setTimeout> | undefined;
/** Diz ao backend quais são as próximas faixas reais da fila (ele baixa só o começo de cada uma). */
export function syncPrecache() {
  if (!backend) return;
  clearTimeout(precacheTimer);
  precacheTimer = setTimeout(() => {
    const s = usePlayer.getState();
    const count = Number(getSetting("preload")) || 0;
    const upcoming = s.repeat === "one" ? [] : s.queue.slice(s.index + 1).map((id) => playableExt(id)).filter((e): e is ExtInfo => !!e);
    engine.precache(upcoming, count);
  }, 250);
}

/** Qual é a próxima faixa da fila (a mesma lógica de `next`, sem os casos que precisam buscar mais músicas). */
export function nextCandidate(s: { queue: string[]; index: number; repeat: string }): { index: number; id: string } | null {
  if (!s.queue.length) return null;
  if (s.repeat === "one") return { index: s.index, id: s.queue[s.index] };
  if (s.index < s.queue.length - 1) return { index: s.index + 1, id: s.queue[s.index + 1] };
  if (s.repeat === "all" && s.queue.length > 1 && (getSetting("noLoadMoreOnRepeat") || !(getSetting("autoLoadMore") && getSetting("similarContent")))) return { index: 0, id: s.queue[0] };
  return null;
}

let nextTimer: ReturnType<typeof setTimeout> | undefined;
/** Entrega ao motor a próxima faixa real (gapless sempre; crossfade se ligado). */
export function syncNext() {
  if (!backend) return;
  clearTimeout(nextTimer);
  nextTimer = setTimeout(() => {
    const s = usePlayer.getState();
    const cur = getTrack(s.queue[s.index]);
    const c = nextCandidate(s);
    const nx = c ? getTrack(c.id) : undefined;
    const curExt = cur && playableExt(cur.id), nxExt = nx && playableExt(nx.id);
    if (!curExt || !nxExt || !getSetting("autoplay")) return void engine.setNext(null, false);
    // álbum contínuo: mesma coleção real nas duas faixas e a opção "desativar em álbuns sem pausa" ligada
    const pair = !!getSetting("crossfadeGapless") && !!curExt.albumId && curExt.albumId === nxExt.albumId;
    engine.setNext(nxExt, pair);
  }, 300);
}

/**
 * Histórico de escuta: a faixa só entra depois de `historyDuration` segundos realmente ouvidos
 * (o tempo conta só com a reprodução andando; pular de volta ou pausar não conta).
 */
export function initHistoryTracker() {
  let id = "", listened = 0, done = false, lastPos = 0;
  usePlayer.subscribe((s) => {
    const cur = s.queue[s.index] ?? "";
    if (cur !== id) { id = cur; listened = 0; done = false; lastPos = s.position; return; }
    const d = s.position - lastPos; lastPos = s.position;
    if (done || !s.playing || s.buffering || d <= 0 || d > 2) return;
    listened += d / Math.max(0.25, s.speed);
    if (listened >= Math.max(1, Number(getSetting("historyDuration")))) {
      done = true;
      if (id && !getSetting("pauseHistory")) useLib.getState().pushHistory(id);
    }
  });
}

/** Liga os eventos `audio:*` ao player e leva ao backend as configurações de volume, cache, pré-cache, EQ, normalização e crossfade. */
export async function initBackend() {
  if (!backend) return;
  const P = usePlayer;
  const current = () => { const s = P.getState(); return getTrack(s.queue[s.index]); };
  const real = (id?: string) => { const t = id ? getTrack(id) : undefined; return t?.ext ? t : undefined; };
  // Eventos de uma reprodução anterior (token menor) ou de uma faixa de demonstração são ignorados.
  const fresh = (p: { token: number }) => {
    if (!current()?.ext) return false;
    const have = P.getState().engineToken;
    if (p.token < have) return false;
    if (p.token > have) P.setState({ engineToken: p.token });
    return true;
  };
  const fixDuration = (sec: number) => { const t = current(); if (t && Math.abs(t.duration - sec) > 1) t.duration = Math.round(sec); };

  await onEvent<any>("audio:position", (p) => {
    if (!fresh(p)) return;
    P.setState({ position: p.position }); if (p.duration) fixDuration(p.duration);
    const next = liveBitrate(P.getState().info, p.liveBitrate, getSetting("liveBitrate") !== false);
    if (next) P.setState({ info: next });
  });
  await onEvent<any>("audio:state", (p) => {
    if (!fresh(p)) return;
    if (p.state === "loading" || p.state === "buffering") P.setState({ buffering: true });
    else if (p.state === "playing") { errorStreak = 0; P.setState({ buffering: false, playing: true }); }
    else if (p.state === "paused") P.setState({ playing: false, buffering: false });
    else if (p.state === "error") P.getState().setError(p.message ?? "Erro de reprodução");
  });
  await onEvent<any>("audio:loaded", (p) => {
    if (!fresh(p)) return;
    P.setState({ info: { key: p.key, source: p.source, codec: p.codec, bitrate: p.bitrate } });
    if (p.duration) fixDuration(p.duration);
  });
  await onEvent<any>("audio:ended", (p) => { if (fresh(p)) P.getState().trackEnded(); });
  // O motor passou sozinho para a faixa pré-carregada (gapless ou crossfade): só acompanha o índice, sem tocar de novo.
  await onEvent<any>("audio:advanced", (p) => {
    const s = P.getState();
    let idx = nextCandidate(s)?.index ?? -1;
    if (idx < 0 || s.queue[idx] !== p.key) idx = s.queue.findIndex((id, i) => i > s.index && id === p.key); // a fila mudou no meio do caminho
    if (idx < 0) idx = s.queue.indexOf(p.key);
    if (idx < 0) return;
    loadedId = s.queue[idx];
    P.setState({ index: idx, position: 0, playing: true, buffering: false, error: null, engineToken: Math.max(s.engineToken, p.token), info: { key: p.key, source: p.source, codec: p.codec, bitrate: p.bitrate } });
    if (p.duration) fixDuration(p.duration);
  });
  // O dispositivo de saída padrão do sistema mudou (fones, caixas, HDMI…) e o motor já passou a tocar nele. Se a taxa de
  // amostragem é outra, o que estava decodificado ficou na taxa antiga: recarrega a faixa de onde estava.
  await onEvent<any>("audio:device", (p) => {
    const s = P.getState(); const id = s.queue[s.index];
    if (!p.rateChanged || !real(id) || loadedId !== id) return;
    restart(typeof p.position === "number" ? p.position : s.position, !s.playing);
  });
  // a faixa atual carregou: agora dá para entregar a próxima ao motor
  await onEvent<any>("audio:loaded", () => syncNext());

  const syncCache = () => { const mb = Number(getSetting("maxSongCache")); engine.cacheConfigure(mb < 0 ? 1_000_000 : mb, !!getSetting("songCache")); };
  const syncAudio = () => {
    engine.setNormalization(!!getSetting("normalization"), Number(getSetting("loudnessLevel")));
    engine.setSkipSilence(getSetting("skipSilence") ? (getSetting("skipSilenceInstant") ? 2 : 1) : 0);
    engine.setAutomix(getSetting("automix") ? 1 + Math.max(0, AUTOMIX_STYLES.indexOf(String(getSetting("automixStyle") ?? "auto"))) : 0, Number(getSetting("automixBars") ?? 8));
    engine.setCrossfade(getSetting("crossfade") ? Number(getSetting("crossfadeDuration")) : 0);
    if (getSetting("eqOn")) {
      const gains = [
        Number(getSetting("eq31")), Number(getSetting("eq62")), Number(getSetting("eq125")),
        Number(getSetting("eq250")), Number(getSetting("eq500")), Number(getSetting("eq1k")),
        Number(getSetting("eq2k")), Number(getSetting("eq4k")), Number(getSetting("eq8k")), Number(getSetting("eq16k")),
      ];
      engine.setEq(true, gains, Number(getSetting("eqPreamp")));
    } else {
      engine.setEq(false, [], 0);
    }
  };
  syncCache(); syncAudio();
  const s0 = P.getState(); engine.setVolume(s0.muted ? 0 : s0.volume); engine.setSpeed(s0.speed);
  P.subscribe((s, prev) => { if (s.queue !== prev.queue || s.index !== prev.index || s.repeat !== prev.repeat) { syncPrecache(); syncNext(); } });
  const watched = ["songCache", "maxSongCache", "preload", "providerOrder", "providerOff",
    "normalization", "loudnessLevel", "skipSilence", "skipSilenceInstant", "crossfade", "crossfadeDuration", "automix", "automixStyle", "automixBars", "crossfadeGapless", "autoplay",
    "eqOn", "eqPreamp", "eq31", "eq62", "eq125", "eq250", "eq500", "eq1k", "eq2k", "eq4k", "eq8k", "eq16k"];
  const read = () => JSON.stringify(watched.map((k) => getSetting(k)));
  let last = read();
  useSettings.subscribe(() => {
    const now = read(); if (now === last) return; last = now;
    syncCache(); syncPrecache(); syncAudio(); syncNext();
  });
  syncPrecache();
}
