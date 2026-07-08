# omie-sync-kmno — Sync de Conta Corrente

Recria o sync que travou em 18/05/2026 pras tabelas `omie_current_accounts` e
`omie_current_account_transactions` da KMNO. Roda como GitHub Action, de 6 em
6 horas (ou manualmente).

## Status: ✅ Resolvido (08/07/2026)

Endpoint confirmado por teste real: **`https://app.omie.com.br/api/v1/financas/extrato/`**,
call **`ListarExtrato`**. Retorna `nSaldoAtual` já calculado pelo Omie —
o script não soma lançamento nenhum manualmente.

**Limite de período**: máximo ~90 dias por chamada. O script sempre pede
os últimos 89 dias até hoje — isso já basta pro `nSaldoAtual` vir correto
(o Omie contabiliza o saldo anterior ao período internamente).

**Lição aprendida**: uma tentativa anterior de calcular o saldo somando
manualmente os lançamentos de `omie_current_account_transactions` deu
resultado errado (contas apareceram com centenas de milhares negativos,
quando o valor real era positivo e modesto — provavelmente algum
lançamento de transferência entre contas contado com sinal ou lado
errado). Trocar pra usar o `nSaldoAtual` do próprio Omie eliminou esse
bug — vale considerar isso um alerta geral: nunca recalcular manualmente
algo que a fonte de dado já calcula, quando dá pra evitar.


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
   (chave: `omie_id`), incluindo o `fluxo_caixa` calculado a partir do
   `nao_fluxo` da API.
2. Pra cada conta, chama `financas/extrato/` (`ListarExtrato`,
   `cExibirApenasSaldo: 'S'`, janela dos últimos 89 dias) → grava
   `saldo_atual`, `saldo_disponivel` e `saldo_atualizado_em` na mesma linha
   da conta em `omie_current_accounts`.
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
