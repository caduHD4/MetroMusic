//! Vídeo da faixa no Tocando agora. O `<video>` da interface pede `mmvideo://<videoId>`; aqui o pedido vai à CDN do
//! YouTube em blocos fechados, porque ela responde 403 a `Range: bytes=0-` (que é o que o `<video>` manda).

use crate::model::Res;
use crate::providers::{youtube, ytmusic};
use tauri::http::{header, Request, Response, StatusCode};

const CHUNK: u64 = 1024 * 1024;

/// A faixa é um vídeo (não só a capa do álbum) e há um formato que dá para tocar?
#[tauri::command]
pub async fn yt_video(video_id: String) -> Res<bool> {
    if !valid_id(&video_id) || !ytmusic::is_video(&video_id).await? { return Ok(false); }
    // falha aqui pode ser só a rede: vai como erro, para a interface não guardar "não tem vídeo"
    youtube::resolve_video(&video_id).await.map(|_| true)
}

fn valid_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Trecho a pedir (início e fim inclusivos) para o cabeçalho `Range` recebido, limitado a um bloco.
fn window(range: Option<&str>, len: u64) -> Option<(u64, u64)> {
    let (a, b) = match range {
        Some(r) => r.strip_prefix("bytes=")?.split_once('-')?,
        None => ("0", ""),
    };
    let start: u64 = a.parse().ok()?;
    if start >= len { return None; }
    let asked = if b.is_empty() { len - 1 } else { b.parse::<u64>().ok()? };
    if asked < start { return None; }
    Some((start, asked.min(len - 1).min(start + CHUNK - 1)))
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
    let mut r = Response::new(vec![]);
    *r.status_mut() = status;
    r
}

pub async fn serve(req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let id = req.uri().path().trim_start_matches('/').to_string();
    if !valid_id(&id) { return empty(StatusCode::BAD_REQUEST); }
    let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).map(str::to_string);
    // a URL da CDN expira: se ela recusar, resolve de novo uma vez
    for _ in 0..2 {
        let Ok(s) = youtube::resolve_video(&id).await else { break };
        let Some((start, end)) = window(range.as_deref(), s.len) else { return empty(StatusCode::RANGE_NOT_SATISFIABLE) };
        let sent = crate::http::CLIENT.get(&s.url)
            .header("User-Agent", s.ua)
            .header("Accept-Encoding", "identity")
            .header("Range", format!("bytes={start}-{end}"))
            .timeout(std::time::Duration::from_secs(20))
            .send().await;
        let Ok(resp) = sent else { break };
        if resp.status().as_u16() == 206 {
            let Ok(bytes) = resp.bytes().await else { break };
            if bytes.is_empty() { break; }
            let last = start + bytes.len() as u64 - 1;
            return Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, "video/mp4")
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_RANGE, format!("bytes {start}-{last}/{}", s.len))
                .header(header::CONTENT_LENGTH, bytes.len())
                .body(bytes.to_vec())
                .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR));
        }
        youtube::invalidate_video(&id);
    }
    empty(StatusCode::BAD_GATEWAY)
}

#[cfg(test)]
mod tests {
    use super::{valid_id, window, CHUNK};

    #[test]
    fn range_aberto_vira_um_bloco() {
        assert_eq!(window(Some("bytes=0-"), 10 * CHUNK), Some((0, CHUNK - 1)));
        assert_eq!(window(None, 500), Some((0, 499)));
        assert_eq!(window(Some("bytes=100-199"), 500), Some((100, 199)));
        assert_eq!(window(Some("bytes=400-9999"), 500), Some((400, 499)));
    }
    #[test]
    fn range_invalido() {
        assert_eq!(window(Some("bytes=500-"), 500), None);
        assert_eq!(window(Some("bytes=9-3"), 500), None);
        assert_eq!(window(Some("linhas=0-"), 500), None);
    }
    #[test]
    fn id_do_video() {
        assert!(valid_id("rzcCpHLA_8g"));
        assert!(!valid_id("../segredo!"));
        assert!(!valid_id("curto"));
    }
}
