import { useEffect, useState } from "react";
import { Gift, WifiOff } from "lucide-react";
import type { RCollection } from "../lib/engine";
import { fetchRecaps } from "../lib/ytRecaps";
import { RemoteCard } from "../components/remote";
import { Grid } from "../components/media";
import { Btn, Empty, Spinner } from "../components/ui";

/** "Ver tudo" da prateleira Recaps: todos os Recaps que o YouTube Music fez para a conta. */
export default function YtRecaps() {
  const [list, setList] = useState<RCollection[] | null>(null);
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let dead = false;
    setList(null); setError("");
    fetchRecaps().then((l) => { if (!dead) setList(l); }).catch((e) => { if (!dead) setError(String(e)); });
    return () => { dead = true; };
  }, [nonce]);
  if (error) return <Empty icon={<WifiOff />} title="Não foi possível abrir" text={error}><Btn variant="primary" onClick={() => setNonce((n) => n + 1)}>Tentar de novo</Btn></Empty>;
  if (!list) return <div className="grid place-items-center h-80 text-t3"><Spinner className="size-7" /></div>;
  return (
    <div className="px-8 pt-5 pb-10">
      <h1 className="text-[2.1rem] font-bold tracking-tight mb-6">Recaps</h1>
      {list.length ? <Grid>{list.map((c) => <RemoteCard key={c.id} c={c} />)}</Grid> : <Empty icon={<Gift />} title="Nada por aqui" text="O YouTube Music ainda não fez nenhum Recap para esta conta." />}
    </div>
  );
}
