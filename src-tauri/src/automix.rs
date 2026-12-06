//! Automix: análise de cada faixa (BPM, fase da batida, tom, começo e fim da parte forte) e plano da transição.
//!
//! A análise roda em segundo plano, decodificando a faixa por conta própria (`audio::analyze_track`), e o resultado fica
//! guardado em disco: cada vez que a faixa é analisada de novo, o que se aprendeu antes é combinado com o novo
//! (estrutura = média móvel; BPM e tom ficam com o mais confiável). Assim a estrutura de cada faixa melhora com o uso.

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::OnceLock;

const HOP: usize = 256;
const TARGET_FS: f32 = 11_025.0;
const WIN: usize = 8192;
const LOW_NOTE: i32 = 48; // C3
const HIGH_NOTE: i32 = 95; // B6

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Analysis {
    /// 0 = não deu para medir (sem batida clara).
    pub bpm: f32,
    /// Segundos até a primeira batida.
    pub phase: f32,
    pub bpm_conf: f32,
    /// Tom: nota (0 = dó … 11 = si) e se é menor; `None` se não deu para medir.
    pub key: Option<(u8, bool)>,
    pub key_conf: f32,
    /// Quando a parte forte começa e quando termina (segundos).
    pub intro_end: f32,
    pub outro_start: f32,
    pub duration: f32,
    /// Quantas análises foram combinadas neste registro.
    pub n: u32,
}

impl Analysis {
    pub fn camelot(&self) -> Option<String> { self.key.map(|(pc, minor)| camelot(pc, minor)) }
}

pub fn camelot(pc: u8, minor: bool) -> String {
    let major_pc = if minor { (pc as u32 + 3) % 12 } else { pc as u32 };
    let n = ((7 + (major_pc * 7) % 12) % 12) + 1;
    format!("{}{}", n, if minor { 'A' } else { 'B' })
}

/// Distância harmônica pela roda Camelot: 0 igual, 1 vizinho ou relativo, 2+ distante.
pub fn camelot_distance(a: (u8, bool), b: (u8, bool)) -> u32 {
    let n = |k: (u8, bool)| camelot(k.0, k.1)[..camelot(k.0, k.1).len() - 1].parse::<i32>().unwrap_or(1);
    let ring = { let d = (n(a) - n(b)).rem_euclid(12); d.min(12 - d) as u32 };
    ring + if a.1 != b.1 { 1 } else { 0 }
}

// ───────── Análise

pub struct Analyzer {
    factor: usize,
    fs: f32,
    acc: f32,
    acc_n: usize,
    prev: f32,
    hop_buf: Vec<f32>,
    /// Energia (média do quadrado) e energia da primeira diferença (realça ataques), um valor por hop.
    energy: Vec<f32>,
    hf: Vec<f32>,
    ring: Vec<f32>,
    total: usize,
    next_chroma: usize,
    chroma: [f32; 12],
    windows: u32,
    cos_w: Vec<f32>,
    notes: Vec<f32>,
}

impl Analyzer {
    pub fn new(src_rate: u32) -> Self {
        let factor = ((src_rate as f32 / TARGET_FS).round() as usize).max(1);
        let fs = src_rate as f32 / factor as f32;
        let cos_w = (0..WIN).map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / WIN as f32).cos()).collect();
        let notes = (LOW_NOTE..=HIGH_NOTE).map(|m| 440.0 * 2f32.powf((m - 69) as f32 / 12.0)).collect();
        Analyzer { factor, fs, acc: 0.0, acc_n: 0, prev: 0.0, hop_buf: Vec::with_capacity(HOP), energy: vec![], hf: vec![], ring: vec![0.0; WIN], total: 0,
                   next_chroma: (fs * 8.0) as usize, chroma: [0.0; 12], windows: 0, cos_w, notes }
    }

    /// Alimenta com quadros mono na taxa original.
    pub fn push(&mut self, mono: &[f32]) {
        for &x in mono {
            self.acc += x; self.acc_n += 1;
            if self.acc_n == self.factor { let v = self.acc / self.factor as f32; self.acc = 0.0; self.acc_n = 0; self.sample(v); }
        }
    }

    fn sample(&mut self, v: f32) {
        self.ring[self.total % WIN] = v;
        self.total += 1;
        self.hop_buf.push(v);
        if self.hop_buf.len() == HOP {
            let (mut e, mut h) = (0.0f32, 0.0f32);
            for &s in &self.hop_buf { e += s * s; let d = s - self.prev; h += d * d; self.prev = s; }
            self.energy.push(e / HOP as f32); self.hf.push(h / HOP as f32);
            self.hop_buf.clear();
        }
        // um quadro de croma por segundo, do 8º ao 128º segundo (a parte do meio é a mais estável)
        if self.total >= self.next_chroma && self.total as f32 <= self.fs * 128.0 && self.total >= WIN {
            self.next_chroma += self.fs as usize;
            self.chroma_window();
        }
    }

    fn chroma_window(&mut self) {
        let start = self.total % WIN;
        let mut x = vec![0.0f32; WIN];
        for i in 0..WIN { x[i] = self.ring[(start + i) % WIN] * self.cos_w[i]; }
        let mut mags = Vec::with_capacity(self.notes.len());
        for &f in &self.notes {
            let coeff = 2.0 * (2.0 * std::f32::consts::PI * f / self.fs).cos();
            let (mut s1, mut s2) = (0.0f32, 0.0f32);
            for &v in &x { let s0 = v + coeff * s1 - s2; s2 = s1; s1 = s0; }
            mags.push((s1 * s1 + s2 * s2 - coeff * s1 * s2).max(0.0).sqrt());
        }
        let sum: f32 = mags.iter().sum();
        if sum < 1e-4 { return; }
        for (i, m) in mags.iter().enumerate() { self.chroma[((LOW_NOTE + i as i32).rem_euclid(12)) as usize] += m / sum; }
        self.windows += 1;
    }

    pub fn finish(self) -> Option<Analysis> {
        let hop_s = HOP as f32 / self.fs;
        let duration = self.energy.len() as f32 * hop_s;
        if self.energy.len() < (10.0 / hop_s) as usize { return None; } // menos de 10 s: não vale a análise
        let (bpm, phase, bpm_conf) = estimate_tempo(&self.hf, hop_s);
        let (key, key_conf) = estimate_key(&self.chroma);
        let (intro_end, outro_start) = estimate_structure(&self.energy, hop_s);
        Some(Analysis { bpm, phase, bpm_conf, key, key_conf, intro_end, outro_start, duration, n: 1 })
    }
}

fn estimate_tempo(hf: &[f32], hop_s: f32) -> (f32, f32, f32) {
    let r = 1.0 / hop_s; // quadros de envelope por segundo
    let len = hf.len().min((120.0 * r) as usize);
    if len < (12.0 * r) as usize { return (0.0, 0.0, 0.0); }
    let mean = hf[..len].iter().sum::<f32>() / len as f32;
    if mean < 1e-9 { return (0.0, 0.0, 0.0); }
    // fluxo de onset: subida do log da energia de ataque, sem a média local
    let lg: Vec<f32> = hf[..len].iter().map(|&e| (1.0 + 20.0 * e / mean).ln()).collect();
    let mut flux: Vec<f32> = (0..len).map(|i| if i == 0 { 0.0 } else { (lg[i] - lg[i - 1]).max(0.0) }).collect();
    let w = (r * 0.8) as usize;
    let avg: Vec<f32> = (0..len).map(|i| { let a = i.saturating_sub(w); let b = (i + w).min(len - 1); flux[a..=b].iter().sum::<f32>() / (b - a + 1) as f32 }).collect();
    for i in 0..len { flux[i] = (flux[i] - avg[i]).max(0.0); }
    let max_lag = (r * 60.0 / 55.0 * 4.0) as usize + 2;
    let mut acf = vec![0.0f32; max_lag + 1];
    for l in 0..=max_lag { let mut s = 0.0; for i in l..len { s += flux[i] * flux[i - l]; } acf[l] = s / (len - l) as f32; }
    if acf[0] < 1e-9 { return (0.0, 0.0, 0.0); }
    let at = |x: f32| -> f32 { let i = x.floor() as usize; if i + 1 >= acf.len() { return 0.0; } let f = x - i as f32; acf[i] * (1.0 - f) + acf[i + 1] * f };
    let prior = |bpm: f32| (-0.5 * ((bpm / 120.0).ln() / 0.55).powi(2)).exp();
    let mut best = (0.0f32, 0.0f32); let mut scores = vec![];
    let mut bpm = 70.0f32;
    while bpm <= 180.0 {
        let l = r * 60.0 / bpm;
        let s: f32 = (1..=4).map(|m| at(l * m as f32)).sum::<f32>() / acf[0] * prior(bpm);
        scores.push(s);
        if s > best.0 { best = (s, bpm); }
        bpm += 0.25;
    }
    scores.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let median = scores[scores.len() / 2].max(1e-9);
    let conf = best.0 / median;
    if conf < 1.4 { return (0.0, 0.0, conf); }
    // refina o BPM (passos de 0,05) e acha a fase: a grade de batidas que mais cai em ataques, na faixa toda analisada
    let fit = |bpm: f32| -> (f32, f32) {
        let p = r * 60.0 / bpm;
        let (mut bp, mut bs) = (0.0f32, -1.0f32);
        let mut ph = 0.0f32;
        while ph < p {
            let (mut s, mut k) = (0.0f32, 0.0f32);
            while ph + k * p < (len - 1) as f32 { let x = ph + k * p; let i = x.floor() as usize; let f = x - i as f32; s += flux[i] * (1.0 - f) + flux[i + 1] * f; k += 1.0; }
            let s = s / k.max(1.0);
            if s > bs { bs = s; bp = ph; }
            ph += 0.25;
        }
        (bs, bp)
    };
    let (mut fb, mut fbpm, mut fph) = (-1.0f32, best.1, 0.0f32);
    let mut cand = best.1 - 0.6;
    while cand <= best.1 + 0.6 { let (s, ph) = fit(cand); if s > fb { fb = s; fbpm = cand; fph = ph; } cand += 0.05; }
    (fbpm, fph / r, conf)
}

const KS_MAJOR: [f32; 12] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR: [f32; 12] = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

fn corr(x: &[f32; 12], prof: &[f32; 12], shift: usize) -> f32 {
    let mx = x.iter().sum::<f32>() / 12.0; let mp = prof.iter().sum::<f32>() / 12.0;
    let (mut n, mut dx, mut dp) = (0.0, 0.0, 0.0);
    for i in 0..12 { let a = x[(i + shift) % 12] - mx; let b = prof[i] - mp; n += a * b; dx += a * a; dp += b * b; }
    if dx <= 0.0 || dp <= 0.0 { 0.0 } else { n / (dx.sqrt() * dp.sqrt()) }
}

fn estimate_key(chroma: &[f32; 12]) -> (Option<(u8, bool)>, f32) {
    if chroma.iter().sum::<f32>() < 1e-3 { return (None, 0.0); }
    let mut all: Vec<(f32, u8, bool)> = vec![];
    for pc in 0..12u8 {
        // o perfil começa na tônica: gira o croma para que `pc` fique na posição 0
        all.push((corr(chroma, &KS_MAJOR, pc as usize), pc, false));
        all.push((corr(chroma, &KS_MINOR, pc as usize), pc, true));
    }
    all.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    let (best, second) = (all[0], all[1]);
    if best.0 < 0.45 { return (None, best.0); }
    (Some((best.1, best.2)), best.0 - second.0)
}

fn estimate_structure(energy: &[f32], hop_s: f32) -> (f32, f32) {
    let per = ((1.0 / hop_s).round() as usize).max(1);
    let db: Vec<f32> = energy.chunks(per).map(|c| 10.0 * (c.iter().sum::<f32>() / c.len() as f32 + 1e-10).log10()).collect();
    let mut sorted = db.clone(); sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let level = sorted[(sorted.len() as f32 * 0.75) as usize];
    let thr = level - 6.0;
    let loud = |i: usize| db[i] >= thr;
    let first = (0..db.len()).find(|&i| loud(i) && db.get(i + 1).map_or(true, |_| loud(i + 1))).unwrap_or(0);
    let last = (0..db.len()).rev().find(|&i| loud(i) && (i == 0 || loud(i - 1))).unwrap_or(db.len().saturating_sub(1));
    (first as f32, (last + 1) as f32)
}

// ───────── Plano da transição

/// Estilo Automático: escolhe o estilo (1 fade, 2 corte rápido, 3 troca de grave, 4 filtro, 5 vocal, 6 impacto, 7 etéreo)
/// para este par de músicas, pelo tempo, pelo tom e pela forma como a música que sai termina.
pub fn auto_style(a: &Analysis, b: &Analysis, out_dur: f64) -> u32 {
    let both = a.bpm > 0.0 && b.bpm > 0.0;
    if !both { return 1; } // sem batida clara: fade clássico
    let mut r = a.bpm / b.bpm;
    while r > 1.41 { r /= 2.0; }
    while r < 0.707 { r *= 2.0; }
    let tdiff = (r - 1.0).abs();
    let kd = match (a.key, b.key) { (Some(x), Some(y)) => camelot_distance(x, y), _ => 2 };
    if tdiff > 0.12 { return 6; }          // tempos muito diferentes: corte direto, sem tentar misturar
    if tdiff > 0.06 { return 4; }          // diferentes: o filtro esconde a emenda
    if kd >= 3 { return 4; }               // tons distantes: some o brilho de quem sai antes de misturar
    let tail = out_dur - a.outro_start as f64;
    if tail > 20.0 { return 1; }           // final longo e calmo: fade
    if a.bpm >= 118.0 && b.bpm >= 118.0 && kd <= 1 { return 3; } // dançante e no mesmo tom: troca de grave
    if a.bpm < 95.0 && b.bpm < 95.0 && kd <= 1 { return 7; }     // lenta e harmônica: etéreo
    if tdiff <= 0.02 && kd == 0 { return 5; }                     // praticamente o mesmo som: vocal
    1
}

#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    /// Posição (s) da faixa que sai em que a transição começa.
    pub start: f64,
    pub secs: f64,
    /// Velocidade com que a faixa que entra começa (volta a 1,0 ao fim da transição).
    pub in_speed: f32,
    /// Quanto da faixa que entra é pulado para a primeira batida cair no começo da transição (s).
    pub in_skip: f64,
    pub mode: &'static str,
    pub style: u32,
    pub key_dist: Option<u32>,
}

/// Duração base por compasso (4 tempos). Sem BPM medido, supõe 120 bpm.
fn bar_secs(a: &Analysis) -> f64 { if a.bpm > 0.0 { 240.0 / a.bpm as f64 } else { 2.0 } }

pub fn plan(a: &Analysis, b: &Analysis, style_factor: f64, bars: u32, out_dur: f64, style: u32) -> Plan {
    let both = a.bpm > 0.0 && b.bpm > 0.0;
    let (mut r, mut mode) = (1.0f32, "cheio");
    if both {
        r = a.bpm / b.bpm;
        while r > 1.41 { r /= 2.0; }
        while r < 0.707 { r *= 2.0; }
    }
    let tdiff = (r - 1.0).abs();
    let key_dist = match (a.key, b.key) { (Some(x), Some(y)) => Some(camelot_distance(x, y)), _ => None };
    let mut blend = 1.0f64;
    if both && tdiff > 0.06 { blend = 0.4; mode = "curto (tempos diferentes)"; }
    else if key_dist.map_or(false, |d| d >= 3) { blend = 0.6; mode = "médio (tons distantes)"; }
    let secs = (bars as f64 * bar_secs(a) * style_factor * blend).clamp(1.0, 24.0).min(out_dur / 3.0);
    let latest = out_dur - secs - 0.3;
    let target = if a.outro_start > 0.0 { (a.outro_start as f64).clamp(latest - 30.0, latest) } else { latest };
    let mut start = target.max(0.0);
    if a.bpm > 0.0 && start > 5.0 {
        let bar = bar_secs(a);
        let ph = a.phase as f64;
        start = ph + ((start - ph) / bar).floor() * bar;
        if start < 0.0 { start = target.max(0.0); }
    }
    let (in_speed, in_skip) = if both && tdiff <= 0.06 { (r, (b.phase as f64).min(bar_secs(b) / 2.0)) } else { (1.0, 0.0) };
    Plan { start, secs, in_speed, in_skip, mode, key_dist, style }
}

// ───────── Armazenamento

#[derive(Default)]
struct Db { map: HashMap<String, Analysis>, busy: HashSet<String>, path: Option<PathBuf> }
static DB: OnceLock<Mutex<Db>> = OnceLock::new();
fn db() -> &'static Mutex<Db> { DB.get_or_init(|| Mutex::new(Db::default())) }

pub fn init(path: PathBuf) {
    let mut d = db().lock();
    if let Ok(s) = std::fs::read_to_string(&path) { if let Ok(m) = serde_json::from_str(&s) { d.map = m; } }
    d.path = Some(path);
}
pub fn get(key: &str) -> Option<Analysis> { db().lock().map.get(key).cloned() }
/// Marca a faixa como "em análise"; `false` se já está pronta ou em andamento.
pub fn claim(key: &str) -> bool { let mut d = db().lock(); if d.map.contains_key(key) || d.busy.contains(key) { false } else { d.busy.insert(key.to_string()); true } }
pub fn release(key: &str) { db().lock().busy.remove(key); }

/// Guarda o resultado combinando com o que já se sabia da faixa.
pub fn put(key: &str, new: Analysis) -> Analysis {
    let mut d = db().lock();
    let merged = match d.map.get(key) { Some(old) => merge(old, &new), None => new };
    d.map.insert(key.to_string(), merged.clone());
    if d.map.len() > 4000 { let k = d.map.keys().next().cloned(); if let Some(k) = k { d.map.remove(&k); } }
    if let Some(p) = d.path.clone() { if let Ok(s) = serde_json::to_string(&d.map) { let _ = std::fs::write(p, s); } }
    merged
}

pub fn merge(old: &Analysis, new: &Analysis) -> Analysis {
    let n = old.n.max(1) as f32; let w = 1.0 / (n + 1.0).min(4.0);
    let mut out = new.clone();
    out.n = old.n + 1;
    // estrutura: média móvel entre as análises
    out.intro_end = old.intro_end + (new.intro_end - old.intro_end) * w;
    out.outro_start = old.outro_start + (new.outro_start - old.outro_start) * w;
    // batida e tom: fica o mais confiável
    if old.bpm > 0.0 && (new.bpm == 0.0 || old.bpm_conf > new.bpm_conf) { out.bpm = old.bpm; out.phase = old.phase; out.bpm_conf = old.bpm_conf; }
    if old.key.is_some() && (new.key.is_none() || old.key_conf > new.key_conf) { out.key = old.key; out.key_conf = old.key_conf; }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn click_track(bpm: f32, secs: f32, fs: f32, offset: f32) -> Vec<f32> {
        let n = (secs * fs) as usize; let mut x = vec![0.0f32; n];
        let beat = 60.0 / bpm; let mut t = offset;
        let mut seed = 12345u32;
        while t < secs {
            let i = (t * fs) as usize;
            for k in 0..(0.03 * fs) as usize { if i + k < n { seed = seed.wrapping_mul(1664525).wrapping_add(1013904223); let noise = ((seed >> 16) as f32 / 32768.0) - 1.0; x[i + k] += noise * 0.8 * (-(k as f32) / (0.008 * fs)).exp(); } }
            t += beat;
        }
        x
    }
    fn chord(notes: &[f32], secs: f32, fs: f32) -> Vec<f32> {
        (0..(secs * fs) as usize).map(|i| notes.iter().map(|f| 0.15 * (2.0 * std::f32::consts::PI * f * i as f32 / fs).sin()).sum()).collect()
    }
    fn run(x: &[f32], fs: u32) -> Analysis { let mut a = Analyzer::new(fs); for c in x.chunks(4096) { a.push(c); } a.finish().expect("analisou") }

    #[test]
    fn mede_o_bpm_e_a_fase_de_uma_batida() {
        for bpm in [90.0f32, 120.0, 128.0, 150.0] {
            let a = run(&click_track(bpm, 60.0, 44_100.0, 0.2), 44_100);
            assert!((a.bpm - bpm).abs() < 1.5, "esperado {bpm}, medido {} (conf {})", a.bpm, a.bpm_conf);
            let beat = 60.0 / bpm;
            let d = ((a.phase - 0.2) / beat).rem_euclid(1.0); let d = d.min(1.0 - d) * beat;
            assert!(d < 0.06, "fase {} esperada 0.2 (erro {d})", a.phase);
        }
    }

    #[test]
    fn acha_o_tom_de_um_acorde() {
        let f = |m: i32| 440.0 * 2f32.powf((m - 69) as f32 / 12.0);
        // lá menor: A3 C4 E4 e A2; dó maior: C4 E4 G4
        let am = run(&chord(&[f(57), f(60), f(64), f(69)], 40.0, 44_100.0), 44_100);
        assert_eq!(am.key, Some((9, true)), "{:?}", am.key);
        assert_eq!(am.camelot().as_deref(), Some("8A"));
        let c = run(&chord(&[f(60), f(64), f(67), f(72)], 40.0, 44_100.0), 44_100);
        assert_eq!(c.key, Some((0, false)));
        assert_eq!(c.camelot().as_deref(), Some("8B"));
    }

    #[test]
    fn roda_camelot() {
        assert_eq!(camelot(7, false), "9B"); assert_eq!(camelot(2, false), "10B"); assert_eq!(camelot(6, false), "2B");
        assert_eq!(camelot(4, true), "9A"); assert_eq!(camelot(1, true), "12A");
        assert_eq!(camelot_distance((0, false), (9, true)), 1); // 8B e 8A
        assert_eq!(camelot_distance((0, false), (7, false)), 1); // 8B e 9B
        assert_eq!(camelot_distance((0, false), (6, false)), 6);
    }

    #[test]
    fn acha_comeco_e_fim_da_parte_forte() {
        let fs = 11_025.0;
        let mut x = vec![0.0f32; (6.0 * fs) as usize]; // 6 s quase mudos
        x.iter_mut().enumerate().for_each(|(i, v)| *v = 0.003 * (i as f32 * 0.3).sin());
        x.extend(chord(&[220.0, 330.0], 40.0, fs));
        x.extend((0..(14.0 * fs) as usize).map(|i| 0.002 * (i as f32 * 0.2).sin()));
        let a = run(&x, 11_025);
        assert!((a.intro_end - 6.0).abs() <= 1.5, "intro {}", a.intro_end);
        assert!((a.outro_start - 46.0).abs() <= 1.5, "outro {}", a.outro_start);
    }

    fn an(bpm: f32, phase: f32, key: Option<(u8, bool)>, outro: f32) -> Analysis { Analysis { bpm, phase, bpm_conf: 5.0, key, key_conf: 0.2, intro_end: 0.0, outro_start: outro, duration: 200.0, n: 1 } }

    #[test]
    fn plano_alinha_na_grade_e_adapta_ao_tempo() {
        let a = an(120.0, 0.25, Some((0, false)), 190.0);
        let b = an(122.0, 0.3, Some((7, false)), 0.0);
        let p = plan(&a, &b, 1.0, 8, 200.0, 1);
        assert_eq!(p.mode, "cheio");
        assert!((p.secs - 16.0).abs() < 1e-6);
        assert!(((p.start - 0.25) / 2.0 - ((p.start - 0.25) / 2.0).round()).abs() < 1e-6, "começa num compasso: {}", p.start);
        assert!(p.start + p.secs <= 199.7);
        assert!((p.in_speed - 120.0 / 122.0).abs() < 1e-4);
        assert!((p.in_skip - 0.3).abs() < 1e-6);
        // tempos muito diferentes: transição curta e sem esticar
        let c = an(90.0, 0.0, None, 0.0);
        let q = plan(&a, &c, 1.0, 8, 200.0, 1);
        assert!(q.secs < p.secs && q.in_speed == 1.0 && q.in_skip == 0.0);
        // meio tempo conta como o mesmo tempo (60 vs 120)
        let h = an(60.5, 0.0, None, 0.0);
        assert!((plan(&a, &h, 1.0, 8, 200.0, 1).in_speed - 120.0 / 121.0 * 0.5 * 2.0).abs() < 0.02);
        // sem análise: supõe 120 bpm
        let n = an(0.0, 0.0, None, 0.0);
        assert!((plan(&n, &n, 1.0, 8, 200.0, 1).secs - 16.0).abs() < 1e-6);
    }

    #[test]
    fn estilo_automatico_escolhe_por_par() {
        let k = Some((0, false));
        let dance = an(124.0, 0.0, k, 195.0);
        assert_eq!(auto_style(&dance, &an(125.0, 0.0, Some((7, false)), 0.0), 200.0), 3);
        assert_eq!(auto_style(&dance, &an(90.0, 0.0, k, 0.0), 200.0), 6);
        assert_eq!(auto_style(&dance, &an(134.0, 0.0, k, 0.0), 200.0), 4);
        assert_eq!(auto_style(&dance, &an(124.0, 0.0, Some((6, false)), 0.0), 200.0), 4);
        assert_eq!(auto_style(&an(0.0, 0.0, None, 0.0), &dance, 200.0), 1);
        assert_eq!(auto_style(&an(124.0, 0.0, k, 150.0), &an(124.0, 0.0, k, 0.0), 200.0), 1);
        assert_eq!(auto_style(&an(80.0, 0.0, k, 195.0), &an(82.0, 0.0, Some((7, false)), 0.0), 200.0), 7);
    }

    #[test]
    fn aprende_combinando_analises() {
        let mut a = an(120.0, 0.1, Some((0, false)), 190.0); a.intro_end = 10.0;
        let mut b = an(0.0, 0.0, None, 180.0); b.intro_end = 14.0; b.bpm_conf = 0.0;
        let m = merge(&a, &b);
        assert_eq!(m.bpm, 120.0); assert_eq!(m.key, Some((0, false))); assert_eq!(m.n, 2);
        assert!(m.intro_end > 10.0 && m.intro_end < 14.0);
    }
}
