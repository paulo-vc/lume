//! Servidor TURN próprio (opcional): quem quiser cola o endereço, o usuário e a senha de um servidor
//! dele. O Lume não traz nenhum. Sem isso configurado, nada muda: a conexão é só direta.
//!
//! O TURN é o último recurso do WebRTC: o caminho direto continua com prioridade, e o vídeo só passa
//! pelo servidor (cifrado) quando nada mais funciona. Basta um dos dois lados ter TURN.
//!
//! Limite: as conexões nativas (criar sala, transmitir, retransmitir) usam só TURN por UDP, porque a
//! `webrtc` 0.21 ignora `transport=tcp` e `turns:`. Quem assiste usa o WebRTC do WebView2, que aceita todos.

use rtc::peer_connection::configuration::RTCIceTransportPolicy;
use rtc::peer_connection::transport::RTCIceServer;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;

#[derive(Clone, Default, Deserialize)]
pub struct Turn {
    pub urls: Vec<String>,
    pub user: String,
    pub pass: String,
}

/// O que está valendo para as conexões nativas (a interface guarda e manda ao abrir o app).
static CURRENT: Mutex<Option<Turn>> = Mutex::new(None);

/// Endereço que a biblioteca aceita e consegue usar. Um endereço inválido na configuração faria
/// toda conexão falhar, até as diretas; por isso o que não serve fica de fora.
fn usable(url: &str) -> bool {
    let Ok(u) = rtc::ice::url::Url::parse_url(url) else { return false };
    u.scheme == rtc::ice::url::SchemeType::Turn && u.proto.to_string() == "udp"
}

fn native_only(t: Turn) -> Option<Turn> {
    let urls: Vec<String> = t.urls.into_iter().filter(|u| u.len() <= 300 && usable(u)).take(4).collect();
    (!urls.is_empty() && !t.user.is_empty() && !t.pass.is_empty()).then_some(Turn { urls, user: t.user, pass: t.pass })
}

fn server(t: Turn) -> RTCIceServer {
    RTCIceServer { urls: t.urls, username: t.user, credential: t.pass }
}

/// Servidores de uma conexão: o STUN de sempre e, se houver, o TURN da pessoa.
/// `local`: a prévia da própria tela não sai do PC, então não usa TURN.
pub fn ice_servers(local: bool) -> Vec<RTCIceServer> {
    let mut v = vec![RTCIceServer {
        urls: vec!["stun:stun.l.google.com:19302".into(), "stun:stun.cloudflare.com:3478".into()],
        ..Default::default()
    }];
    if !local {
        v.extend(CURRENT.lock().unwrap().clone().map(server));
    }
    v
}

/// Só para teste: `LUME_TEST_TURN_ONLY=1` obriga as conexões nativas a passar pelo TURN.
pub fn policy(local: bool) -> RTCIceTransportPolicy {
    if !local && std::env::var("LUME_TEST_TURN_ONLY").as_deref() == Ok("1") {
        RTCIceTransportPolicy::Relay
    } else {
        RTCIceTransportPolicy::All
    }
}

/// Guarda o TURN das próximas conexões (None ou vazio = desligado).
#[tauri::command]
pub fn set_turn(turn: Option<Turn>) {
    *CURRENT.lock().unwrap() = turn.and_then(native_only);
}

#[derive(Serialize, Debug)]
pub struct Tested {
    /// há algum endereço que as conexões nativas conseguem usar (TURN por UDP)
    pub usable: bool,
    /// o servidor aceitou o usuário e a senha e deu um endereço de repasse
    pub ok: bool,
}

/// Pede um endereço de repasse ao servidor com a mesma biblioteca que as conexões nativas usam.
#[tauri::command]
pub async fn test_turn(turn: Turn) -> Tested {
    let Some(t) = native_only(turn) else { return Tested { usable: false, ok: false } };
    Tested { usable: true, ok: probe(t).await.unwrap_or(false) }
}

async fn probe(t: Turn) -> Result<bool, String> {
    use rtc::peer_connection::configuration::RTCConfigurationBuilder;
    use webrtc::peer_connection::{PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCIceGatheringState};

    struct Done(tokio::sync::mpsc::Sender<()>);
    #[async_trait::async_trait]
    impl PeerConnectionEventHandler for Done {
        async fn on_ice_gathering_state_change(&self, s: RTCIceGatheringState) {
            if s == RTCIceGatheringState::Complete {
                let _ = self.0.try_send(());
            }
        }
    }

    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
    let config = RTCConfigurationBuilder::new().with_ice_servers(vec![server(t)]).with_ice_transport_policy(RTCIceTransportPolicy::Relay).build();
    let pc = PeerConnectionBuilder::new()
        .with_configuration(config)
        .with_handler(std::sync::Arc::new(Done(tx)))
        .with_runtime(webrtc::runtime::default_runtime().ok_or("runtime indisponível")?)
        .with_udp_addrs(crate::net::udp_addrs(None))
        .build()
        .await
        .map_err(|e| e.to_string())?;
    let run = async {
        pc.create_data_channel("t", None).await.map_err(|e| e.to_string())?;
        let offer = pc.create_offer(None).await.map_err(|e| e.to_string())?;
        pc.set_local_description(offer).await.map_err(|e| e.to_string())?;
        // Olha a cada instante em vez de esperar o fim: uma placa de rede sem saída (VPN) atrasaria tudo.
        for _ in 0..32 {
            let end = tokio::time::timeout(std::time::Duration::from_millis(250), rx.recv()).await.is_ok();
            if pc.local_description().await.is_some_and(|d| d.sdp.contains(" typ relay")) {
                return Ok(true);
            }
            if end {
                break;
            }
        }
        Ok(false)
    };
    let out = run.await;
    let _ = pc.close().await;
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(urls: &[&str], user: &str, pass: &str) -> Option<Turn> {
        native_only(Turn { urls: urls.iter().map(|s| s.to_string()).collect(), user: user.into(), pass: pass.into() })
    }

    #[test]
    fn so_o_que_a_conexao_nativa_usa() {
        let got = t(&["turn:a.com:3478", "turn:a.com:80?transport=tcp", "turns:a.com:443?transport=tcp", "stun:a.com", "lixo", "turn:b.com:3478?transport=udp"], "u", "s").unwrap();
        assert_eq!(got.urls, ["turn:a.com:3478", "turn:b.com:3478?transport=udp"]);
        assert!(t(&["turns:a.com:443"], "u", "s").is_none());
        assert!(t(&["turn:a.com:3478"], "", "s").is_none());
        assert!(t(&["turn:a.com:3478"], "u", "").is_none());
    }

    /// Contra um servidor de verdade: LUME_TURN="turn:host:porta|usuario|senha".
    /// `cargo test turn_de_verdade -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn turn_de_verdade() {
        let env = std::env::var("LUME_TURN").expect("defina LUME_TURN");
        let p: Vec<&str> = env.split('|').collect();
        let turn = |pass: &str| Turn { urls: vec![p[0].into()], user: p[1].into(), pass: pass.into() };
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let t0 = std::time::Instant::now();
            let good = test_turn(turn(p[2])).await;
            println!("senha certa: {good:?} em {:?}", t0.elapsed());
            let bad = test_turn(turn("senha-errada")).await;
            println!("senha errada: {bad:?} em {:?}", t0.elapsed());
            assert!(good.ok);
            assert!(!bad.ok);
        });
    }
}
