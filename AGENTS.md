# Continuidade entre agentes (Claude, ChatGPT)

Projeto **Orb** — acesso remoto open source da UWY (desmembrado do Workspace).

Antes de mudar: leia este arquivo e o `README.md`. Ao terminar, registre o que mudou
(em `projetos/orb/ESTADO.md` do repo `Delta-1/COMUNICACAO-AGENTES`, mesmo padrão dos outros projetos).

## Arquitetura (resumo)
- Sinalização: Supabase Realtime, canal `orb-<codigo>`, event `signal`, `{to:"agent"|"operator", type, ...}`.
- WebRTC: agente cria a oferta + data channels `control` (input) e `files` (transferência); operador responde.
- Input (canal control, JSON): `move/move-rel/down/up/click/scroll/type/key/combo` (ver `agent/src/main.js`).
- Arquivos (canal files, JSON): `list/get/put-begin/put-chunk/put-end/mkdir/rename/delete`.
- Qualidade: presets em `agent/src/renderer.js` (QUALITY); operador manda `set-quality`.

## Decisões
- Canal por **código** (não por agentId) para o console standalone achar a máquina só com o código.
- Reusa o Supabase do Workspace (mesmo projeto). Config pública em `agent/config.public.json`.
- Console é estático, servido em `orb.uwy.app` (serviço REMOTO, Railway brave-possibility).

## Próximos (ver Roadmap no README)
Conta online, "coroar" (acesso não-assistido), modo app↔app, TURN próprio, projeto Zeta.
