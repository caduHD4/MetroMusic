// Ponte entre a janela principal (dona do estado do player) e o resto do sistema:
// mini-player, bandeja, mídia do sistema, atalhos globais, notificações e inicialização.

import { DEFAULTS } from "./settingsSchema";
import { albumOf, artistOf, extLyrics, getTrack } from "./catalog";
import { ensureLyrics, useLyricsStore } from "./lyricsStore";
import { currentWindow, emitEvent, invoke, isTauri, onEvent } from "./native";
import { engine } from "./engine";
import { useLib } from "../store/library";
import { usePlayer } from "../store/player";
import { useUI } from "../store/ui";
import { getSetting, useSettings } from "../store/settings";

/** Resumo do que o mini-player precisa para se desenhar. */
export interface Snap {
  id: string; title: string; artist: string; album: string; hue: number; seed: number;
  duration: number; position: number; playing: boolean; liked: boolean; speed: number; explicit: boolean; art?: string;
  shuffle: boolean; repeat: "off" | "all" | "one";
  /** Só quando o mini-player expandido pede: as próximas faixas (`i` é o índice na fila) e a letra da faixa atual. */
  up?: { i: number; id: string; title: string; artist: string; art?: string; hue: number; seed: number }[];
  lyrics?: { state: "loading" | "none" | "ok"; synced: boolean; lines: { t: number; text: string }[] };
}

/** O que o mini-player expandido está mostrando no lugar da capa (ele avisa com o comando `detail`). */
let miniDetail: "none" | "queue" | "lyrics" = "none";

function snap(): Snap | null {
  const p = usePlayer.getState();
  const t = getTrack(p.queue[p.index]);
  if (!t) return null;
  return {
    id: t.id, title: t.title, artist: artistOf(t), album: albumOf(t), hue: t.hue, seed: t.seed, duration: t.duration,
    position: p.position, playing: p.playing, liked: useLib.getState().liked.includes(t.id), speed: p.speed, explicit: t.explicit, art: t.art,
    shuffle: p.shuffle, repeat: p.repeat,
    ...(miniDetail === "queue" ? { up: p.queue.slice(p.index + 1, p.index + 41).map((id, k) => { const x = getTrack(id); return x && { i: p.index + 1 + k, id, title: x.title, artist: artistOf(x), art: x.art, hue: x.hue, seed: x.seed }; }).filter(Boolean) as NonNullable<Snap["up"]> } : {}),
    ...(miniDetail === "lyrics" ? { lyrics: miniLyrics(t.id) } : {}),
  };
}

function miniLyrics(id: string): NonNullable<Snap["lyrics"]> {
  const l = extLyrics.get(id);
  if (l) return { state: "ok", synced: l.synced, lines: l.lines.map((x) => ({ t: x.t, text: x.text })) };
  const loading = useLyricsStore.getState().loading[id] ?? !extLyrics.has(id);
  return { state: loading ? "loading" : "none", synced: false, lines: [] };
}

function nativeUpdate() {
  const s = snap();
  invoke("update_now_playing", {
    title: s?.title ?? "", artist: s?.artist ?? "", album: s?.album ?? "", duration: s?.duration ?? 0,
    position: s?.position ?? 0, playing: s?.playing ?? false, media: !!getSetting("systemMedia"),
  });
}

async function notifyTrack() {
  const s = snap();
  if (!isTauri || !s || !s.playing || !getSetting("trackNotifications") || document.hasFocus()) return;
  try {
    const n = await import("@tauri-apps/plugin-notification");
    let ok = await n.isPermissionGranted();
    if (!ok) ok = (await n.requestPermission()) === "granted";
    if (ok) n.sendNotification({ title: s.title, body: s.artist });
  } catch (e) { console.warn("notificação indisponível:", e); }
}

/** Teclas de mídia e atalhos globais. No Wayland puro o sistema pode recusar o registro. */
async function syncShortcuts() {
  if (!isTauri) return;
  try {
    const gs = await import("@tauri-apps/plugin-global-shortcut");
    await gs.unregisterAll();
    const reg = async (key: string, run: () => void) => {
      try { await gs.register(key, (e) => { if (e.state === "Pressed") run(); }); }
      catch (e) { console.warn("atalho global indisponível:", key, e); }
    };
    const P = () => usePlayer.getState();
    // Com os controles de mídia do sistema ligados (MPRIS, SMTC, Now Playing) o próprio sistema entrega
    // as teclas; registrar de novo as dispararia duas vezes. No Linux o registro por atalho nem existe.
    const linux = /Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent);
    if (getSetting("mediaKeys") && !getSetting("systemMedia") && !linux) {
      await reg("MediaPlayPause", () => P().toggle());
      await reg("MediaTrackNext", () => P().next());
      await reg("MediaTrackPrevious", () => P().prev());
    }
    if (getSetting("globalShortcuts")) {
      await reg("CommandOrControl+Alt+Space", () => P().toggle());
      await reg("CommandOrControl+Alt+Right", () => P().next());
      await reg("CommandOrControl+Alt+Left", () => P().prev());
    }
  } catch (e) { console.warn("atalhos globais indisponíveis:", e); }
}

async function syncAutostart() {
  if (!isTauri) return;
  try {
    const a = await import("@tauri-apps/plugin-autostart");
    const want = !!getSetting("launchAtLogin"), has = await a.isEnabled();
    if (want && !has) await a.enable();
    if (!want && has) await a.disable();
  } catch (e) { console.warn("iniciar com o sistema indisponível:", e); }
}

/** Idioma e país do conteúdo ("Padrão do sistema" usa o do navegador/sistema) e uso do login ao navegar. */
export function contentPrefs() {
  const sys = (typeof navigator !== "undefined" && navigator.language) || "en-US";
  const lang = String(getSetting("contentLanguage")), country = String(getSetting("contentCountry"));
  return {
    language: lang === "system" ? sys : lang,
    country: country === "system" ? (sys.split("-")[1] ?? "US") : country,
    loginForBrowse: getSetting("useLoginForBrowse") !== false,
  };
}
function syncContentPrefs() {
  const c = contentPrefs();
  invoke("content_prefs_set", { language: c.language, country: c.country, loginForBrowse: c.loginForBrowse });
  invoke("audio_quality_set", { quality: String(getSetting("audioQuality")), soundcloud: String(getSetting("soundcloudQuality")) });
}

/** Mantém a tela ligada enquanto o Tocando agora está aberto e a música toca (opção "Manter a tela ligada"). */
export function wantAwake(keepAwake: boolean, nowPlaying: boolean, playing: boolean) { return keepAwake && nowPlaying && playing; }

let started = false;
/** Liga tudo. Chamado uma vez, só na janela principal. */
export function startBridge() {
  if (started) return;
  started = true;

  let lastKey = "", lastPush = 0;
  const push = () => { lastPush = Date.now(); emitEvent("mm:state", snap()); };

  // Posição chega a 10 Hz; só repassamos mudanças relevantes e uma amostra por segundo.
  usePlayer.subscribe((s, prev) => {
    const id = s.queue[s.index];
    const key = `${id}|${s.playing}|${s.speed}|${s.buffering}|${s.shuffle}|${s.repeat}|${miniDetail === "queue" ? s.queue.length + "." + s.index : ""}`;
    const seeked = Math.abs(s.position - prev.position) > 1.5;
    if (key === lastKey && !seeked && Date.now() - lastPush < 1000) return;
    const trackChanged = !lastKey.startsWith(`${id}|`);
    const changed = key !== lastKey;
    lastKey = key;
    push();
    if (changed || seeked) nativeUpdate();
    if (trackChanged) notifyTrack();
    if (trackChanged && miniDetail === "lyrics") { const t = getTrack(id); if (t) void ensureLyrics(t); }
  });
  useLib.subscribe((s, prev) => { if (s.liked !== prev.liked) push(); });
  useLyricsStore.subscribe(() => { if (miniDetail === "lyrics") push(); });

  onEvent<{ type: string; value?: number }>("mm:cmd", ({ type, value }) => {
    const P = usePlayer.getState();
    switch (type) {
      case "toggle": return P.toggle();
      case "play": if (!P.playing) P.toggle(); return;
      case "pause": if (P.playing) P.toggle(); return;
      case "next": return P.next();
      case "prev": return P.prev();
      case "seek": if (typeof value === "number") P.seek(value); return;
      case "shuffle": return P.toggleShuffle();
      case "repeat": return P.cycleRepeat();
      case "jump": if (typeof value === "number" && value >= 0 && value < P.queue.length) P.jump(value); return;
      case "detail": {
        miniDetail = value === 1 ? "queue" : value === 2 ? "lyrics" : "none";
        if (miniDetail === "lyrics") { const t = getTrack(P.queue[P.index]); if (t) void ensureLyrics(t); }
        return push();
      }
      case "like": { const id = P.queue[P.index]; if (id) useLib.getState().toggleLike(id); return; }
    }
  });
  onEvent("mm:hello", push);

  // Configurações que o sistema precisa saber.
  const get = (k: string) => { const v = useSettings.getState().v; return k in v ? v[k] : DEFAULTS[k]; };
  const watched = ["closeToTray", "mediaKeys", "globalShortcuts", "launchAtLogin", "systemMedia"];
  let lastCfg = JSON.stringify(watched.map(get));
  useSettings.subscribe(() => {
    const cfg = JSON.stringify(watched.map(get));
    if (cfg === lastCfg) return;
    const [ct, mk, gs, ll, sm] = JSON.parse(cfg), [oct, omk, ogs, oll, osm] = JSON.parse(lastCfg);
    lastCfg = cfg;
    if (ct !== oct) invoke("set_close_to_tray", { enabled: !!ct });
    if (mk !== omk || gs !== ogs) syncShortcuts();
    if (ll !== oll) syncAutostart();
    if (sm !== osm) nativeUpdate();
  });

  invoke("set_close_to_tray", { enabled: !!getSetting("closeToTray") });
  syncShortcuts();
  if (getSetting("launchAtLogin")) syncAutostart();
  nativeUpdate();
  if (isTauri && getSetting("startMinimized")) currentWindow().then((w) => w.minimize());

  // Tela ligada
  let awake = false;
  const syncAwake = () => {
    const want = wantAwake(!!getSetting("keepAwake"), useUI.getState().nowPlaying, usePlayer.getState().playing);
    if (want === awake) return;
    awake = want;
    invoke("keep_awake_set", { on: want })?.catch?.((e: unknown) => { awake = false; console.warn("manter a tela ligada:", e); });
  };
  useUI.subscribe(syncAwake); usePlayer.subscribe(syncAwake); useSettings.subscribe(syncAwake);

  // Conteúdo: idioma, país e login ao navegar. Ao mudar, a próxima abertura da Início/Explorar já usa os novos valores.
  syncContentPrefs();
  const prefsKey = () => JSON.stringify([contentPrefs(), getSetting("audioQuality"), getSetting("soundcloudQuality")]);
  let lastPrefs = prefsKey(), lastQuality = getSetting("audioQuality");
  useSettings.subscribe(() => {
    const now = prefsKey(); if (now === lastPrefs) return; lastPrefs = now; syncContentPrefs();
    const q = getSetting("audioQuality");
    // "Preferir cache após trocar a qualidade" desligado: o que já foi baixado na qualidade antiga é descartado
    if (q !== lastQuality) { lastQuality = q; if (!getSetting("expKeepCacheOnQuality")) engine.cacheClear(); }
  });
}
