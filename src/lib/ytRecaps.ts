// Recaps do YouTube Music. A biblioteca só tem os que a pessoa salvou; todos os que o YouTube fez para ela
// estão na prateleira "Recaps" da Início. Juntamos as duas fontes, na ordem da Início.
import { engine, type RCollection, type RItem, type RSection } from "./engine";

/** Reconhece pelo id (o título muda com o idioma, e uma playlist sua pode se chamar "Retrospectiva"). */
export function isRecap(c: RCollection): boolean {
  return /^VL(LRYR|LRSR|RDRP)/.test(c.id) || (c.id.startsWith("VLRDTMAK") && /replay/i.test(c.title));
}

/** Prateleira de Recaps: o "Ver tudo" dela, no YouTube, aponta para o canal da pessoa e não serve. */
export function isRecapShelf(s: RSection): boolean {
  const cols = s.items.flatMap((i) => (i.collection ? [i.collection] : []));
  return !!s.more?.startsWith("UC") && cols.length > 0 && cols.every(isRecap);
}

async function fromHome(): Promise<RItem[]> {
  let feed = await engine.ytHome();
  for (let part = 0; feed && part < 8; part++) {
    const shelf = feed.sections.find(isRecapShelf);
    if (shelf) return shelf.items;
    if (!feed.continuation) break;
    feed = await engine.ytHome(null, feed.continuation);
  }
  return [];
}

export async function fetchRecaps(): Promise<RCollection[]> {
  const [home, lib] = await Promise.allSettled([fromHome(), engine.ytLibrary("playlists").then((p) => p?.items ?? [])]);
  if (home.status === "rejected" && lib.status === "rejected") throw lib.reason;
  const out = new Map<string, RCollection>();
  for (const r of [home, lib]) {
    if (r.status !== "fulfilled") continue;
    for (const { collection: c } of r.value) if (c && isRecap(c) && !out.has(c.id)) out.set(c.id, c);
  }
  return [...out.values()];
}
