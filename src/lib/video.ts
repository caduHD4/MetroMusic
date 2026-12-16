// Vídeo da faixa (YouTube Music) para o botão Música/Vídeo do Tocando agora.
import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke, isTauri } from "./native";
import { useLowPerf } from "./perf";
import type { Track } from "./catalog";

const known = new Map<string, boolean>();

/** Endereço do vídeo da faixa, ou `null` (é só a capa do álbum, não é do YouTube, ou modo leve). */
export function useVideo(t?: Track | null): string | null {
  const low = useLowPerf();
  const id = !low && isTauri && t?.ext?.provider === "youtube" ? t.ext.id : null;
  const [found, setFound] = useState<string | null>(() => (id && known.get(id) ? id : null));
  useEffect(() => {
    if (!id) { setFound(null); return; }
    const hit = known.get(id);
    setFound(hit ? id : null);
    if (hit !== undefined) return;
    let alive = true;
    // erro de rede não entra no cache: a próxima abertura tenta de novo
    invoke<boolean>("yt_video", { videoId: id }).then((ok) => { if (ok === undefined) return; known.set(id, ok); if (alive && ok) setFound(id); }).catch(() => {});
    return () => { alive = false; };
  }, [id]);
  return found && found === id ? convertFileSrc(found, "mmvideo") : null;
}
