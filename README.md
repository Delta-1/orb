# Orb — Acesso Remoto

AnyDesk-like **open source** da UWY. Desmembrado do Workspace, reusando o mesmo
Supabase para sinalização. Controle de PC por **WebRTC** (P2P), direto do navegador
(`orb.uwy.app`) ou pelo app instalável.

## Como funciona

```
[ Agente no PC controlado ] ⇄ Supabase Realtime (sinalização) ⇄ [ Operador: orb.uwy.app ou app ]
                              └──────────── WebRTC P2P (tela + mouse/teclado + arquivos) ───────────┘
```

- **Sinalização:** canal `orb-<codigo>` no Supabase Realtime (broadcast).
- **Mídia/controle:** WebRTC — vídeo da tela + 2 data channels (`control`, `files`).
- **Código:** 9 dígitos estáveis por máquina (hostname+MAC). Sem conta para suporte rápido.

## Pastas

- `agent/` — app do PC controlado (Electron + nut-js). Gera `.exe` via GitHub Actions.
- `console/` — operador web (`orb.uwy.app`). Página única, usa `@supabase/supabase-js`.

## Agente (PC controlado)

Gerar o `.exe`: suba o repo, rode o workflow **Build Orb Agent (.exe)** (Actions),
baixe o artifact. Ao abrir, mostra o código; sobe junto com o Windows e fica na bandeja.

Rodar em dev: `cd agent && cp config.public.json config.json && npm install && npm start`

## Console (operador)

`console/index.html` é estático. Hoje é servido em `orb.uwy.app` (serviço REMOTO no
Railway, projeto brave-possibility). Recursos: caixa de código central, luz de
carregamento na borda, **lista de máquinas** (localStorage), **qualidade automática**
(sobe/desce com a rede) e **transferência de arquivos** (arrastar p/ enviar, clicar p/ baixar).

## Qualidade

Presets: Ultra 4K (25 Mbps), Alta 1440p (12 Mbps), Média, Baixa, Leve, Jogo 1080p60 (18 Mbps).
Codec preferido H264 (hardware) com fallback VP9; latência de buffer ~0; modo **Auto**
ajusta pela rede (fps/perda/jitter).

## Roadmap (em etapas)

- [x] Acesso remoto P2P (tela + mouse/teclado), navegador e app
- [x] Qualidade adaptativa, troca de monitor, múltiplos monitores
- [x] Transferência de arquivos (enviar/baixar)
- [x] Lista de máquinas no navegador (sem conta)
- [ ] Conta online (máquinas salvas na nuvem, nomear, recorrentes)
- [ ] Privacidade no agente: acesso não-assistido ("coroar" um host de confiança)
- [ ] Modo app↔app (instalador controla outro instalador sem navegador)
- [ ] TURN próprio (acesso fora da mesma rede/VPN)
- [ ] **Zeta**: agente que opera o Orb + WhatsApp + HubCash por conversa

## Licença

A definir (open source — provável MIT).
