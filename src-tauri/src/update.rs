//! Atualização pelo próprio app. O Lume é um arquivo só: baixa o `Lume.exe` novo da página de
//! lançamentos do projeto (endereço fixo, HTTPS), confere o SHA-256 que o GitHub publica, guarda o
//! atual como `Lume.antigo.exe`, põe o novo no mesmo lugar e reabre. O arquivo fica com o mesmo nome
//! e na mesma pasta, então atalhos e a liberação no firewall continuam valendo.

use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Networking::WinHttp::*;

const MAX_EXE: usize = 80 * 1024 * 1024;
/// Argumento que a versão nova recebe ao abrir: o processo antigo, que ela espera fechar.
const AFTER: &str = "--apos-atualizar";

pub struct Ready {
    file: PathBuf,
    sha256: String,
}
/// Versão já baixada e conferida, esperando a pessoa reiniciar.
pub static READY: Mutex<Option<Ready>> = Mutex::new(None);
/// Um download por vez.
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Handle(*mut std::ffi::c_void);
impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
}
fn handle(h: *mut std::ffi::c_void) -> Result<Handle, String> {
    if h.is_null() {
        return Err(windows::core::Error::from_thread().message());
    }
    Ok(Handle(h))
}

/// GET por HTTPS com o WinHTTP do Windows (respeita o proxy do sistema; não segue para HTTP).
/// Entrega os dados em pedaços; `sink` pode parar o download devolvendo erro.
fn get(host: &str, path: &str, mut sink: impl FnMut(&[u8]) -> Result<(), String>) -> Result<(), String> {
    let e = |e: windows::core::Error| e.message();
    unsafe {
        let s = handle(WinHttpOpen(&HSTRING::from("Lume"), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, PCWSTR::null(), PCWSTR::null(), 0))?;
        WinHttpSetTimeouts(s.0, 15_000, 15_000, 30_000, 30_000).map_err(e)?;
        let c = handle(WinHttpConnect(s.0, &HSTRING::from(host), 443, 0))?;
        let r = handle(WinHttpOpenRequest(
            c.0,
            &HSTRING::from("GET"),
            &HSTRING::from(path),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            WINHTTP_FLAG_SECURE,
        ))?;
        WinHttpSendRequest(r.0, None, None, 0, 0, 0).map_err(e)?;
        WinHttpReceiveResponse(r.0, std::ptr::null_mut()).map_err(e)?;
        let (mut status, mut len) = (0u32, 4u32);
        WinHttpQueryHeaders(
            r.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some((&mut status as *mut u32).cast()),
            &mut len,
            std::ptr::null_mut(),
        )
        .map_err(e)?;
        if status != 200 {
            return Err(format!("o GitHub respondeu {status}"));
        }
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let mut n = 0u32;
            WinHttpReadData(r.0, buf.as_mut_ptr().cast(), buf.len() as u32, &mut n).map_err(e)?;
            if n == 0 {
                return Ok(());
            }
            sink(&buf[..n as usize])?;
        }
    }
}

/// "v1.5.2" -> (1, 5, 2). Só aceita exatamente três números.
fn parse_version(v: &str) -> Option<(u32, u32, u32)> {
    let mut it = v.strip_prefix('v').unwrap_or(v).split('.').map(|p| {
        if p.is_empty() || p.len() > 6 || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        p.parse().ok()
    });
    let out = (it.next()??, it.next()??, it.next()??);
    it.next().is_none().then_some(out)
}

#[derive(Debug, PartialEq)]
struct Release {
    tag: String,
    size: usize,
    sha256: String,
}

/// Lê a resposta do GitHub: versão mais nova que `current`, com o `Lume.exe` e o SHA-256 dele.
fn parse_release(json: &[u8], current: &str) -> Result<Release, String> {
    let v: serde_json::Value = serde_json::from_slice(json).map_err(|_| "resposta inválida do GitHub")?;
    let tag = v["tag_name"].as_str().unwrap_or_default().to_string();
    let new = parse_version(&tag).ok_or("versão inválida")?;
    if Some(new) <= parse_version(current) {
        return Err("você já está na versão mais nova".into());
    }
    let a = v["assets"].as_array().and_then(|a| a.iter().find(|a| a["name"] == "Lume.exe")).ok_or("a versão nova ainda não tem o Lume.exe")?;
    let size = a["size"].as_u64().unwrap_or(0) as usize;
    let sha256 = a["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).unwrap_or_default().to_ascii_lowercase();
    if size == 0 || size > MAX_EXE || sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("o GitHub não informou como conferir o arquivo".into());
    }
    Ok(Release { tag, size, sha256 })
}

/// `Lume.exe` -> `Lume.novo.exe` / `Lume.antigo.exe`, na mesma pasta.
fn sibling(exe: &Path, what: &str) -> PathBuf {
    let stem = exe.file_stem().unwrap_or_default().to_string_lossy();
    exe.with_file_name(format!("{stem}.{what}.exe"))
}

fn download(progress: impl Fn(u32)) -> Result<String, String> {
    let mut json = Vec::new();
    get("api.github.com", "/repos/paulo-vc/lume/releases/latest", |b| {
        json.extend_from_slice(b);
        if json.len() > 1024 * 1024 { Err("resposta inválida do GitHub".into()) } else { Ok(()) }
    })?;
    let rel = parse_release(&json, env!("CARGO_PKG_VERSION"))?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let file = sibling(&exe, "novo");
    let res = (|| {
        let mut f = std::fs::File::create(&file).map_err(|_| "sem permissão para gravar na pasta do Lume".to_string())?;
        let (mut hash, mut got, mut last) = (Sha256::new(), 0usize, 0u32);
        get("github.com", &format!("/paulo-vc/lume/releases/download/{}/Lume.exe", rel.tag), |b| {
            got += b.len();
            if got > rel.size {
                return Err("o arquivo veio diferente do esperado".into());
            }
            hash.update(b);
            f.write_all(b).map_err(|e| e.to_string())?;
            let pct = (got * 100 / rel.size) as u32;
            if pct != last {
                last = pct;
                progress(pct);
            }
            Ok(())
        })?;
        f.sync_all().map_err(|e| e.to_string())?;
        if got != rel.size || hex::encode(hash.finalize()) != rel.sha256 {
            return Err("o arquivo baixado não confere".to_string());
        }
        Ok(())
    })();
    if let Err(e) = res {
        let _ = std::fs::remove_file(&file);
        return Err(e);
    }
    *READY.lock().unwrap() = Some(Ready { file, sha256: rel.sha256 });
    Ok(rel.tag.trim_start_matches('v').to_string())
}

/// Troca os arquivos. Se o segundo passo falhar, desfaz o primeiro: nunca fica sem o Lume.exe.
fn swap(exe: &Path, new: &Path, sha256: &str) -> Result<(), String> {
    // Confere de novo: o arquivo pode ter ficado um bom tempo na pasta, esperando.
    let data = std::fs::read(new).map_err(|_| "o arquivo baixado sumiu (o antivírus pode ter removido)")?;
    if hex::encode(Sha256::digest(&data)) != sha256 {
        return Err("o arquivo baixado não confere".into());
    }
    let old = sibling(exe, "antigo");
    let _ = std::fs::remove_file(&old);
    // O Windows deixa renomear um .exe aberto (só não deixa apagar nem gravar por cima).
    std::fs::rename(exe, &old).map_err(|e| format!("não consegui trocar o arquivo: {e}"))?;
    if let Err(e) = std::fs::rename(new, exe) {
        let _ = std::fs::rename(&old, exe);
        return Err(format!("não consegui trocar o arquivo: {e}"));
    }
    Ok(())
}

/// Baixa e confere a versão nova. Manda `update-progress` (0 a 100) para a interface.
#[tauri::command]
pub async fn download_update(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::Emitter;
    let _one = BUSY.try_lock().map_err(|_| "a atualização já está sendo baixada")?;
    tokio::task::spawn_blocking(move || {
        download(|pct| {
            let _ = app.emit("update-progress", pct);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Põe a versão baixada no lugar desta, abre a nova e fecha.
#[tauri::command]
pub async fn apply_update(app: tauri::AppHandle) -> Result<(), String> {
    let r = READY.lock().unwrap().take().ok_or("Nenhuma atualização baixada")?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    swap(&exe, &r.file, &r.sha256)?;
    let mut cmd = std::process::Command::new(&exe);
    cmd.arg(AFTER).arg(std::process::id().to_string());
    // A opção do modo compatível entra de novo ao abrir, se ainda estiver ligada.
    if let Ok(v) = std::env::var(crate::win::WEBVIEW_ARGS) {
        cmd.env(crate::win::WEBVIEW_ARGS, v.replace(crate::win::COMPAT_FLAG, "").trim());
    }
    if let Err(e) = cmd.spawn() {
        // Não abriu (ex.: o antivírus barrou): volta a versão de antes.
        let _ = std::fs::remove_file(&exe);
        let _ = std::fs::rename(sibling(&exe, "antigo"), &exe);
        return Err(format!("a versão nova não abriu: {e}"));
    }
    app.exit(0);
    Ok(())
}

/// Ao abrir: se esta é a versão recém-trocada, espera a antiga fechar; depois apaga o arquivo dela.
pub fn finish_at_start() {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    let args: Vec<String> = std::env::args().collect();
    if let Some(pid) = args.iter().position(|a| a == AFTER).and_then(|i| args.get(i + 1)).and_then(|p| p.parse().ok()) {
        unsafe {
            if let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
                WaitForSingleObject(h, 10_000);
                let _ = CloseHandle(h);
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let _ = std::fs::remove_file(sibling(&exe, "antigo"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(tag: &str, digest: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({ "tag_name": tag, "assets": [
            { "name": "Lume.AppImage", "size": 9, "digest": "sha256:00" },
            { "name": "Lume.exe", "size": 5, "digest": digest } ] }))
        .unwrap()
    }

    #[test]
    fn only_newer_release_with_digest() {
        let d = format!("sha256:{}", "a".repeat(64));
        assert_eq!(parse_release(&json("v1.10.0", &d), "1.9.9").unwrap().sha256, "a".repeat(64));
        assert!(parse_release(&json("v1.9.9", &d), "1.9.9").is_err());
        assert!(parse_release(&json("v1.9.8", &d), "1.9.9").is_err());
        assert!(parse_release(&json("v2.0.0/../x", &d), "1.9.9").is_err());
        assert!(parse_release(&json("v2.0.0", ""), "1.9.9").is_err());
    }

    #[test]
    fn swap_checks_and_replaces() {
        let dir = std::env::temp_dir().join(format!("lume-swap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (exe, new) = (dir.join("Lume.exe"), dir.join("Lume.novo.exe"));
        std::fs::write(&exe, b"velho").unwrap();
        std::fs::write(&new, b"novo!").unwrap();
        // arquivo adulterado: nada muda
        assert!(swap(&exe, &new, &"0".repeat(64)).is_err());
        assert_eq!(std::fs::read(&exe).unwrap(), b"velho");
        swap(&exe, &new, &hex::encode(Sha256::digest(b"novo!"))).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"novo!");
        assert_eq!(std::fs::read(dir.join("Lume.antigo.exe")).unwrap(), b"velho");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
