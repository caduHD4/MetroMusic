//! Preferências de conteúdo que mudam as requisições ao YouTube Music: idioma (`hl`), país (`gl`) e
//! se a sessão da conta é usada ao navegar (Início, Explorar, páginas). A interface envia os valores
//! com `content_prefs_set` ao abrir o app e a cada mudança.

use once_cell::sync::Lazy;
use parking_lot::RwLock;

#[derive(Clone, Debug, PartialEq)]
pub struct Prefs { pub hl: String, pub gl: String, pub login_for_browse: bool }

static PREFS: Lazy<RwLock<Prefs>> = Lazy::new(|| RwLock::new(Prefs { hl: "en".into(), gl: "US".into(), login_for_browse: true }));

static QUALITY: Lazy<RwLock<String>> = Lazy::new(|| RwLock::new("max".into()));
/// Qualidade do áudio (`auto` · `low` · `high` · `max`); valor desconhecido vira `max`.
pub fn quality() -> String { QUALITY_OVERRIDE.try_with(|q| q.clone()).unwrap_or_else(|_| QUALITY.read().clone()) }

tokio::task_local! { static QUALITY_OVERRIDE: String; }
/// Roda `f` com outra qualidade só para essa tarefa (usado pelos downloads, que têm a sua própria opção).
pub async fn with_quality<F: std::future::Future>(q: &str, f: F) -> F::Output {
    let q = match q { "auto" | "low" | "high" | "max" => q.to_string(), _ => "max".into() };
    QUALITY_OVERRIDE.scope(q, f).await
}
/// Trecho da chave do cache que separa as qualidades que escolhem outro formato (`auto` e `max` escolhem o mesmo: sem trecho).
pub fn quality_cache_tag() -> &'static str { match quality().as_str() { "low" => "#low", "high" => "#high", _ => "" } }
pub fn set_quality(q: &str) { *QUALITY.write() = match q { "auto" | "low" | "high" | "max" => q.to_string(), _ => "max".into() }; }

static SC_QUALITY: Lazy<RwLock<String>> = Lazy::new(|| RwLock::new("aac160".into()));
/// Qualidade do SoundCloud (`mp3` · `aac96` · `aac160`); valor desconhecido vira `aac160`.
pub fn sc_quality() -> String { SC_QUALITY.read().clone() }
/// Devolve `true` se o valor mudou.
pub fn set_sc_quality(q: &str) -> bool {
    let n = match q { "mp3" | "aac96" | "aac160" => q.to_string(), _ => "aac160".into() };
    let mut g = SC_QUALITY.write();
    let changed = *g != n; *g = n; changed
}

pub fn get() -> Prefs { PREFS.read().clone() }
pub fn hl() -> String { PREFS.read().hl.clone() }
pub fn gl() -> String { PREFS.read().gl.clone() }
pub fn login_for_browse() -> bool { PREFS.read().login_for_browse }

/// Aceita só códigos no formato esperado (`pt`, `pt-BR`, `BR`); qualquer outra coisa mantém o valor atual.
fn clean(s: &str, current: &str, upper: bool) -> String {
    let ok = !s.is_empty() && s.len() <= 8 && s.chars().all(|c| c.is_ascii_alphabetic() || c == '-');
    if !ok { return current.to_string(); }
    if upper { s.to_ascii_uppercase() } else { s.to_string() }
}

pub fn set(hl: &str, gl: &str, login_for_browse: bool) {
    let mut p = PREFS.write();
    p.hl = clean(hl, &p.hl, false);
    p.gl = clean(gl, &p.gl, true);
    p.login_for_browse = login_for_browse;
}

/// Valor do cabeçalho `Accept-Language` para o idioma atual.
pub fn accept_language() -> String {
    let hl = hl();
    if hl.eq_ignore_ascii_case("en") || hl.starts_with("en-") { format!("{hl},en;q=0.9") } else { format!("{hl},{},en;q=0.8", hl.split('-').next().unwrap_or("en")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    // um teste só: as preferências são globais e testes em paralelo se atropelariam
    #[test]
    fn preferencias() {
        set("pt-BR", "br", false);
        assert_eq!(get(), Prefs { hl: "pt-BR".into(), gl: "BR".into(), login_for_browse: false });
        set("../etc", "", true); // inválidos: mantém os anteriores
        assert_eq!(get(), Prefs { hl: "pt-BR".into(), gl: "BR".into(), login_for_browse: true });
        assert_eq!(accept_language(), "pt-BR,pt,en;q=0.8");
        set("en", "US", true);
        assert_eq!(accept_language(), "en,en;q=0.9");
        set_quality("low"); assert_eq!(quality(), "low");
        set_quality("lixo"); assert_eq!(quality(), "max");
        assert!(set_sc_quality("mp3")); assert!(!set_sc_quality("mp3")); assert_eq!(sc_quality(), "mp3");
        set_sc_quality("lixo"); assert_eq!(sc_quality(), "aac160");
    }
}

#[cfg(test)]
mod quality_tests {
    use super::*;

    #[tokio::test]
    async fn qualidade_do_download_vale_so_dentro_da_tarefa() {
        set_quality("max");
        assert_eq!(quality(), "max");
        with_quality("high", async {
            assert_eq!(quality(), "high");
            assert_eq!(quality_cache_tag(), "#high");
        }).await;
        with_quality("lixo", async { assert_eq!(quality(), "max"); assert_eq!(quality_cache_tag(), ""); }).await;
        assert_eq!(quality(), "max", "fora da tarefa volta a qualidade do player");
        set_quality("auto");
        assert_eq!(quality_cache_tag(), "", "auto e max escolhem o mesmo formato");
        set_quality("max");
    }
}
