# omie-sync-kmno — Sync de Conta Corrente

Recria o sync que travou em 18/05/2026 pras tabelas `omie_current_accounts` e
`omie_current_account_transactions` da KMNO. Roda como GitHub Action, de 6 em
6 horas (ou manualmente).

## Status (atualizado depois de testar ao vivo contra a API real)

✅ **Testado e funcionando**: `ListarContasCorrentes` (cadastro). Já rodei uma
vez manualmente contra o banco real da KMNO — 31 contas, 11 com
`fluxo_caixa = true`. Corrigi 2 bugs que só apareceram no teste real:
- A chave da resposta é `ListarContasCorrentes` (nome do call), não
  `conta_corrente_lista`.
- O campo que diz "isso é caixa de verdade" é `nao_fluxo` (S/N, invertido)
  **dentro do próprio cadastro** — não precisa do endpoint de extrato pra
  essa parte. Já teve caso real de cartão de crédito com `fluxo_caixa=true`
  e conta corrente comum com `fluxo_caixa=false`, então vale confiar nesse
  campo em vez de adivinhar pelo `tipo`.

❌ **Não resolvido**: o endpoint de extrato/lançamentos. Testei ~10
combinações de URL + nome de call (`geral/contacorrente`,
`financas/extratocc`, `financas/contacorrentelancamentos`, com
`ListarExtrato`, `ListarMovimentos`, `ListarLancamentos`, etc.) — dois
desses caminhos de URL existem de verdade (respondem com "Method X not
exists" em vez de 404), mas não encontrei o nome certo do método.

**Próximo passo mais rápido**: confirma no portal do Omie
(`developer.omie.com.br`, mesma tela do print que você mandou) o nome exato
do `call` de "Contas Correntes - Lançamentos" ou "Extrato de Conta
Corrente" — coisa de 30 segundos olhando a doc, contra o tempo que eu ia
gastar continuando a adivinhar. Assim que tiver o nome certo, ajusta a
constante `CALL_EXTRATO` no topo de `scripts/sync-conta-corrente.js` (a URL
mais provável já está certa: `financas/contacorrentelancamentos` ou
`geral/contacorrente`, dado que ambas existem).


## Setup

### 1. Secrets do repositório (Settings → Secrets and variables → Actions)

| Secret | Onde pegar |
|---|---|
| `OMIE_APP_KEY_KMNO` | Portal do Omie da KMNO → Chave de Integração (API) |
| `OMIE_APP_SECRET_KMNO` | Mesma tela |
| `SUPABASE_URL_KMNO` | `https://enedbeguahicctwwhpmb.supabase.co` |
| `SUPABASE_SERVICE_KEY_KMNO` | Painel do Supabase do projeto KMNO → Settings → API → **service_role** key (não é a `anon` key — essa aqui tem permissão de escrita e não pode vazar) |

**Nunca** commita essas chaves no código. O script só lê de variável de
ambiente (`process.env`).

### 2. Rodar manualmente pra testar

No GitHub: aba **Actions** → "Sync Conta Corrente KMNO" → **Run workflow**.

Local (se quiser testar antes de subir pro GitHub):
```bash
export OMIE_APP_KEY_KMNO="..."
export OMIE_APP_SECRET_KMNO="..."
export SUPABASE_URL_KMNO="https://enedbeguahicctwwhpmb.supabase.co"
export SUPABASE_SERVICE_KEY_KMNO="..."
npm run sync
```

### 3. O que o script faz

1. Chama `ListarContasCorrentes` (cadastro) → upsert em `omie_current_accounts`
   (chave: `omie_id`), incluindo o `fluxo_caixa` já calculado a partir do
   `nao_fluxo` da API.
2. Se `FETCH_MOVIMENTOS = true` (topo do script), tenta buscar o extrato de
   cada conta e gravar em `omie_current_account_transactions` — **essa parte
   ainda não funciona** (ver "Status" acima), porque não achei o `call`
   certo. Enquanto isso não for resolvido, considera rodar com
   `FETCH_MOVIMENTOS = false` (só atualiza o cadastro, que já está 100%
   funcional) até confirmar o endpoint certo.
3. Se uma conta der erro, o script **não para** — loga o erro e continua nas
   próximas (assim uma conta com problema não trava a sincronização inteira).

### 4. Ajustar frequência

O cron tá em `.github/workflows/sync-kmno.yml`, `0 */6 * * *` = a cada 6h.
O Omie tem rate limit por chave de API — não recomendo rodar mais frequente
que isso sem confirmar o limite real da conta.

### 5. Depois que isso estiver validado

Vale replicar o mesmo padrão pra RT e Blue Line (hoje sincronizadas por outro
mecanismo que já está em dia) — ter os 3 no mesmo modelo facilita manutenção
futura. Não fiz isso agora porque só a KMNO está com o sync travado.
