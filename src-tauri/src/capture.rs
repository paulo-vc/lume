//! Captura nativa de tela/janela via Windows Graphics Capture.
//! Sem a barra "está compartilhando" do navegador e, no Windows 11, sem a borda amarela.

use rayon::prelude::*;
use serde::Serialize;
use std::sync::mpsc::SyncSender;
use std::sync::Arc;
use std::time::{Duration, Instant};
use windows_capture::capture::{CaptureControl, Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::{GraphicsCaptureApi, InternalCaptureControl};
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings, MinimumUpdateIntervalSettings,
    SecondaryWindowSettings, Settings,
};
use windows_capture::window::Window;

#[derive(Serialize, Clone)]
pub struct Source {
    /// "m:<índice>" para monitor, "w:<hwnd>" para janela
    pub id: String,
    pub kind: &'static str,
    pub title: String,
    pub process: String,
    pub pid: u32,
}

pub fn list_sources() -> Vec<Source> {
    let mut out = Vec::new();
    if let Ok(ms) = Monitor::enumerate() {
        for (i, m) in ms.iter().enumerate() {
            let (w, h) = (m.width().unwrap_or(0), m.height().unwrap_or(0));
            out.push(Source {
                id: format!("m:{}", m.index().unwrap_or(i + 1)),
                kind: "monitor",
                title: format!("Tela {} · {w}×{h}", i + 1),
                process: String::new(),
                pid: 0,
            });
        }
    }
    let me = std::process::id();
    if let Ok(ws) = Window::enumerate() {
        for w in ws {
            let title = w.title().unwrap_or_default();
            let pid = w.process_id().unwrap_or(0);
            if title.trim().is_empty() || pid == me || !w.is_valid() {
                continue;
            }
            if w.width().unwrap_or(0) < 120 || w.height().unwrap_or(0) < 80 {
                continue;
            }
            out.push(Source {
                id: format!("w:{}", w.as_raw_hwnd() as isize),
                kind: "window",
                title,
                process: w.process_name().unwrap_or_default(),
                pid,
            });
        }
    }
    out
}

/// Em quantas partes a conversão pela CPU divide a imagem (uma por núcleo, sem ocupar o PC inteiro).
pub const BANDS: usize = 4;

#[derive(Clone)]
pub struct RawFrame {
    /// pixels na memória (vazio quando o quadro está só na placa de vídeo)
    pub bgra: Arc<Vec<u8>>,
    pub width: usize,
    pub height: usize,
    pub gpu: Option<crate::gpu::GpuFrame>,
}

pub struct Handler {
    tx: SyncSender<RawFrame>,
    scratch: Vec<u8>,
    /// o dispositivo da captura serve também para converter e codificar
    gpu_ok: bool,
    ring: crate::gpu::CopyRing,
    /// controle manual de FPS quando o Windows não suporta MinUpdateInterval (Windows 10 / 11 < 24H2)
    min_gap: Option<Duration>,
    last_sent: Option<Instant>,
}

impl GraphicsCaptureApiHandler for Handler {
    type Flags = (SyncSender<RawFrame>, Option<Duration>);
    type Error = Box<dyn std::error::Error + Send + Sync>;

    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
        let gpu_ok = crate::gpu::prepare_device(&ctx.device);
        let (tx, min_gap) = ctx.flags;
        Ok(Self { tx, scratch: Vec::new(), gpu_ok, ring: crate::gpu::CopyRing::new(), min_gap, last_sent: None })
    }

    fn on_frame_arrived(&mut self, frame: &mut Frame, _c: InternalCaptureControl) -> Result<(), Self::Error> {
        if let Some(gap) = self.min_gap {
            let now = Instant::now();
            if self.last_sent.is_some_and(|t| now.duration_since(t) < gap) {
                return Ok(());
            }
            self.last_sent = Some(now);
        }
        if self.gpu_ok && !crate::gpu::disabled() {
            // Só uma cópia de textura dentro da placa de vídeo; nada vem para a memória.
            let (w, h) = (frame.width() as usize, frame.height() as usize);
            let (dev, ctx) = (frame.device().clone(), frame.device_context().clone());
            if let Ok(g) = self.ring.copy(&dev, &ctx, frame.as_raw_texture()) {
                let _ = self.tx.try_send(RawFrame { bgra: Arc::default(), width: w, height: h, gpu: Some(g) });
                return Ok(());
            }
        }
        let buf = frame.buffer()?;
        let (w, h) = (buf.width() as usize, buf.height() as usize);
        let data = buf.as_nopadding_buffer(&mut self.scratch).to_vec();
        // try_send: se o encoder estiver ocupado o quadro é descartado (nunca acumula atraso).
        let _ = self.tx.try_send(RawFrame { bgra: Arc::new(data), width: w, height: h, gpu: None });
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        Ok(())
    }
}

pub enum Control {
    Wgc(CaptureControl<Handler, Box<dyn std::error::Error + Send + Sync>>),
    Dxgi(crate::dxgi::DxgiControl),
}

impl Control {
    pub fn stop(self) -> Result<(), String> {
        match self {
            Self::Wgc(c) => c.stop().map_err(|e| e.to_string()),
            Self::Dxgi(c) => {
                c.stop();
                Ok(())
            }
        }
    }
}

pub fn start(source_id: &str, fps: u32, tx: SyncSender<RawFrame>) -> Result<Control, String> {
    // Nem todas as opções da Graphics Capture API existem no Windows 10 ou Windows 11 antigos:
    // sem borda (IsBorderRequired) exige build 20348+; janelas secundárias e intervalo mínimo
    // (MinUpdateInterval) exigem Windows 11 24H2+. Usa cada uma só quando o sistema suporta.
    let border_supported = GraphicsCaptureApi::is_border_settings_supported().unwrap_or(false);
    let cursor = if GraphicsCaptureApi::is_cursor_settings_supported().unwrap_or(false) {
        CursorCaptureSettings::WithCursor
    } else {
        CursorCaptureSettings::Default
    };
    let border = if border_supported {
        DrawBorderSettings::WithoutBorder
    } else {
        DrawBorderSettings::Default
    };
    let (interval, min_gap) = if GraphicsCaptureApi::is_minimum_update_interval_supported().unwrap_or(false) {
        (MinimumUpdateIntervalSettings::Custom(Duration::from_micros(1_000_000 / fps.max(1) as u64)), None)
    } else {
        // 85% do intervalo: não descarta quadros em 60 Hz @ 60 fps e limita monitores 120/144/240 Hz.
        (MinimumUpdateIntervalSettings::Default, Some(Duration::from_micros(850_000 / fps.max(1) as u64)))
    };
    let secondary_win = if GraphicsCaptureApi::is_secondary_windows_supported().unwrap_or(false) {
        SecondaryWindowSettings::Include
    } else {
        SecondaryWindowSettings::Default
    };

    let err = |e: &dyn std::fmt::Display| format!("Falha ao iniciar a captura: {e}");
    if let Some(idx) = source_id.strip_prefix("m:") {
        let idx: usize = idx.parse().map_err(|_| "Tela inválida")?;
        let m = Monitor::from_index(idx).map_err(|e| err(&e))?;
        // No Windows 10 (onde a Graphics Capture API força a borda amarela), captura o monitor via
        // DXGI Desktop Duplication — sem borda amarela e direto na GPU. Se falhar, cai para WGC.
        if !border_supported || std::env::var_os("LUME_DXGI").is_some() {
            if let Ok(c) = crate::dxgi::start(m.as_raw_hmonitor(), fps, tx.clone()) {
                return Ok(Control::Dxgi(c));
            }
        }
        let s = Settings::new(
            m,
            cursor,
            border,
            SecondaryWindowSettings::Default,
            interval,
            DirtyRegionSettings::Default,
            ColorFormat::Bgra8,
            (tx, min_gap),
        );
        Handler::start_free_threaded(s).map(Control::Wgc).map_err(|e| err(&e))
    } else if let Some(h) = source_id.strip_prefix("w:") {
        let h: isize = h.parse().map_err(|_| "Janela inválida")?;
        let w = Window::from_raw_hwnd(h as *mut std::ffi::c_void);
        if !w.is_valid() {
            return Err("A janela foi fechada".into());
        }
        let s = Settings::new(
            w,
            cursor,
            border,
            secondary_win,
            interval,
            DirtyRegionSettings::Default,
            ColorFormat::Bgra8,
            (tx, min_gap),
        );
        Handler::start_free_threaded(s).map(Control::Wgc).map_err(|e| err(&e))
    } else {
        Err("Fonte inválida".into())
    }
}

/// Escreve em `out` a linha `y` da imagem já no tamanho de saída: média 2x2 quando é exatamente a
/// metade, senão o ponto mais próximo.
pub fn scale_row(src: &[u8], (sw, sh): (usize, usize), (dw, dh): (usize, usize), y: usize, out: &mut [u8]) {
    let line = |y: usize| &src[y * sw * 4..(y + 1) * sw * 4];
    if (sw, sh) == (dw, dh) {
        out.copy_from_slice(line(y));
    } else if sw == dw * 2 && sh == dh * 2 {
        for ((o, a), b) in out.chunks_exact_mut(4).zip(line(y * 2).chunks_exact(8)).zip(line(y * 2 + 1).chunks_exact(8)) {
            for c in 0..4 {
                o[c] = ((a[c] as u32 + a[c + 4] as u32 + b[c] as u32 + b[c + 4] as u32) / 4) as u8;
            }
        }
    } else {
        let s = line(y * sh / dh);
        for (x, o) in out.chunks_exact_mut(4).enumerate() {
            let i = x * sw / dw * 4;
            o.copy_from_slice(&s[i..i + 4]);
        }
    }
}

/// Reduz a resolução (ver `scale_row`). Mantém dimensões pares.
pub fn downscale(f: &RawFrame, max_h: usize) -> RawFrame {
    let from = (f.width, f.height);
    let to = crate::gpu::target_dims(f.width, f.height, max_h);
    if from == to {
        return f.clone();
    }
    let mut out = vec![0u8; to.0 * to.1 * 4];
    out.par_chunks_exact_mut(to.0 * 4).with_min_len(to.1.div_ceil(BANDS)).enumerate().for_each(|(y, row)| scale_row(&f.bgra, from, to, y, row));
    RawFrame { bgra: Arc::new(out), width: to.0, height: to.1, gpu: None }
}
