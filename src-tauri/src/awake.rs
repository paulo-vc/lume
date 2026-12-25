//! Enquanto este PC transmite, pede ao Windows para não economizar energia com o Lume.
//!
//! O driver da placa usa o relógio fino do Windows para esperar cada quadro codificado. O Windows 11
//! ignora esse relógio em programas que ele considera fora de vista (quando a pessoa transmite um jogo,
//! por exemplo): cada quadro passa a levar uns 31 ms (duas batidas do relógio padrão, de 15,6 ms) e a
//! transmissão sai a 32 fps mesmo pedindo 60. IGNORE_TIMER_RESOLUTION desligado é o que resolve isso.

use std::sync::Mutex;
use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};
use windows::Win32::System::Threading::{
    GetCurrentProcess, ProcessPowerThrottling, SetProcessInformation, PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
    PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION, PROCESS_POWER_THROTTLING_STATE,
};

/// Transmissões em andamento. (Ao trocar de tela, a antiga pode terminar depois de a nova começar.)
static ACTIVE: Mutex<u32> = Mutex::new(0);

/// Vale enquanto existir.
pub struct Awake(());

impl Awake {
    pub fn new() -> Self {
        let mut n = ACTIVE.lock().unwrap();
        *n += 1;
        if *n == 1 {
            unsafe { timeBeginPeriod(1) };
            // O Windows 10 não conhece a opção do relógio e recusa as duas juntas: aí vai só a da velocidade.
            if !control(PROCESS_POWER_THROTTLING_EXECUTION_SPEED | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION) {
                control(PROCESS_POWER_THROTTLING_EXECUTION_SPEED);
            }
        }
        Self(())
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        let mut n = ACTIVE.lock().unwrap();
        *n -= 1;
        if *n == 0 {
            control(0); // o Windows volta a decidir
            unsafe { timeEndPeriod(1) };
        }
    }
}

/// Assume o controle das economias em `mask` e as desliga.
fn control(mask: u32) -> bool {
    let s = PROCESS_POWER_THROTTLING_STATE { Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION, ControlMask: mask, StateMask: 0 };
    unsafe { SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, &s as *const _ as _, std::mem::size_of_val(&s) as u32).is_ok() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_overlapping_shares() {
        let a = Awake::new();
        let b = Awake::new();
        assert_eq!(*ACTIVE.lock().unwrap(), 2);
        drop(a);
        assert_eq!(*ACTIVE.lock().unwrap(), 1);
        drop(b);
        assert_eq!(*ACTIVE.lock().unwrap(), 0);
        assert!(control(PROCESS_POWER_THROTTLING_EXECUTION_SPEED), "o Windows recusou o pedido");
        assert!(control(0));
    }
}
