# Bibliotecas com ajuste do Lume

`rtc-ice/` é a `rtc-ice` 0.21.1 (https://github.com/webrtc-rs/rtc, licença MIT/Apache-2.0), sem os testes
e exemplos, com uma mudança em `src/agent/agent_selector.rs` (procure por `LUME`): quem responde à
conexão passa a aceitar a troca para um caminho melhor. No original ele fica para sempre no primeiro que
funcionou, então o vídeo continuava pelo servidor TURN mesmo depois de achar o caminho direto.

Ao atualizar a `webrtc`, veja se a versão nova já faz isso. Se fizer, apague esta pasta e o
`[patch.crates-io]` do `Cargo.toml`. Se não, copie a `rtc-ice` da versão nova e repita a mudança: com
outra versão, o Cargo ignora esta cópia e só avisa ("patch was not used").
