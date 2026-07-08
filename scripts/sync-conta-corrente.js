/**
 * Sync de Conta Corrente (cadastro + saldo) da KMNO — Omie -> Supabase.
 *
 * Popula/atualiza omie_current_accounts: cadastro das contas (nome, tipo,
 * fluxo_caixa) + saldo_atual (pego já pronto do Omie via
 * financas/extrato — ver abaixo). Não grava lançamento individual em
 * lugar nenhum -- não precisa, o Omie já entrega o saldo calculado.
 *
 * ENDPOINT CONFIRMADO por teste real em 08/07/2026:
 *   https://app.omie.com.br/api/v1/financas/extrato/ , call "ListarExtrato".
 *   Uma tentativa anterior de calcular o saldo somando manualmente os
 *   lançamentos de omie_current_account_transactions deu resultado errado
 *   (uma conta apareceu com quase R$500 mil negativo, quando o valor real
 *   era positivo e modesto) — por isso a mudança pra usar o nSaldoAtual
 *   que o próprio Omie calcula, em vez de somar nós mesmos.
 *
 * Variáveis de ambiente esperadas (configurar como GitHub Secrets, nunca commitar):
 *   OMIE_APP_KEY_KMNO       - App Key da KMNO no Omie
 *   OMIE_APP_SECRET_KMNO    - App Secret da KMNO no Omie
 *   SUPABASE_URL_KMNO       - URL do projeto Supabase da KMNO (ex: https://enedbeguahicctwwhpmb.supabase.co)
 *   SUPABASE_SERVICE_KEY_KMNO - service_role key do projeto Supabase da KMNO (NÃO é a anon key —
 *                                precisa de permissão de escrita, e não deve ser exposta no front-end)
 */

const OMIE_APP_KEY = process.env.OMIE_APP_KEY_KMNO;
const OMIE_APP_SECRET = process.env.OMIE_APP_SECRET_KMNO;
const SUPABASE_URL = process.env.SUPABASE_URL_KMNO;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY_KMNO;

const ENDPOINT_CADASTRO = 'https://app.omie.com.br/api/v1/geral/contacorrente/';
const CALL_CADASTRO = 'ListarContasCorrentes';

// CONFIRMADO por teste real (08/07/2026): financas/extrato/ + ListarExtrato.
// Retorna nSaldoAtual já calculado pelo Omie -- não precisa somar
// lançamento nenhum manualmente (uma tentativa anterior de somar os
// lançamentos deu resultado errado por um bug na soma; esse endpoint
// evita esse problema porque o Omie já faz a conta internamente).
//
// LIMITE IMPORTANTE: o período máximo por chamada é de ~90 dias -- pedir
// um período maior faz o Omie silenciosamente cortar o dPeriodoFinal.
// Por isso sempre pedimos os últimos 89 dias até hoje: isso é suficiente
// pra pegar o nSaldoAtual correto de HOJE (o Omie já contabiliza o saldo
// anterior ao período internamente, não zera do zero).
const ENDPOINT_EXTRATO = 'https://app.omie.com.br/api/v1/financas/extrato/';
const CALL_EXTRATO = 'ListarExtrato';
const DIAS_JANELA_EXTRATO = 89;

function assertEnv() {
  const faltando = [
    ['OMIE_APP_KEY_KMNO', OMIE_APP_KEY],
    ['OMIE_APP_SECRET_KMNO', OMIE_APP_SECRET],
    ['SUPABASE_URL_KMNO', SUPABASE_URL],
    ['SUPABASE_SERVICE_KEY_KMNO', SUPABASE_SERVICE_KEY],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (faltando.length) {
    throw new Error(`Variáveis de ambiente faltando: ${faltando.join(', ')}. Configure como GitHub Secrets.`);
  }
}

async function omieCall(endpoint, call, param) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      call,
      app_key: OMIE_APP_KEY,
      app_secret: OMIE_APP_SECRET,
      param: [param],
    }),
  });
  const data = await res.json();
  if (data.faultstring || data.faultcode) {
    throw new Error(`Omie API error [${call}]: ${data.faultcode || ''} ${data.faultstring || JSON.stringify(data)}`);
  }
  return data;
}

async function supabaseUpsert(table, rows, conflictCols) {
  if (!rows.length) return;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?on_conflict=${conflictCols}`, {
    method: 'POST',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify(rows),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase upsert falhou em ${table}: ${res.status} ${text}`);
  }
}

function paraDataBr(iso) {
  // yyyy-mm-dd -> dd/mm/yyyy (formato que o Omie espera)
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function paraDataIso(br) {
  // dd/mm/yyyy -> yyyy-mm-dd (formato que o Postgres espera)
  if (!br) return null;
  const [d, m, y] = br.split('/');
  return `${y}-${m}-${d}`;
}

async function syncCadastroContas() {
  console.log('Buscando cadastro de contas correntes (ListarContasCorrentes)...');
  const resp = await omieCall(ENDPOINT_CADASTRO, CALL_CADASTRO, { pagina: 1, registros_por_pagina: 200 });
  // ATENÇÃO: confirmado por teste real que a chave da resposta é
  // "ListarContasCorrentes" (nome do call), NÃO "conta_corrente_lista".
  const contas = resp.ListarContasCorrentes || [];
  console.log(`  -> ${contas.length} contas encontradas.`);

  const rows = contas.map(c => ({
    omie_id: String(c.nCodCC),
    cod_cc: c.nCodCC,
    cod_cc_int: c.cCodCCInt || null,
    descricao: c.descricao,
    codigo_banco: c.codigo_banco || null,
    codigo_agencia: c.codigo_agencia || null,
    conta_corrente: c.numero_conta_corrente || null,
    tipo: c.tipo_conta_corrente || c.tipo || null,
    saldo_inicial: c.saldo_inicial || null,
    saldo_data: c.saldo_data ? paraDataIso(c.saldo_data) : null,
    valor_limite: c.valor_limite ?? null,
    inativo: c.inativo === 'S',
    // nao_fluxo: "S"/"N" -- é o próprio Omie dizendo se a conta conta como
    // "caixa de verdade" no relatório de Fluxo de Caixa dele. Confirmado
    // com dado real que é mais confiável que adivinhar pelo campo "tipo"
    // (ex: teve cartão de crédito com nao_fluxo="N" e conta corrente comum
    // com nao_fluxo="S" -- exceções que só esse campo capturaria certo).
    fluxo_caixa: c.nao_fluxo === 'N',
    synced_at: new Date().toISOString(),
  }));

  await supabaseUpsert('omie_current_accounts', rows, 'omie_id');
  console.log(`  -> omie_current_accounts atualizado (${rows.length} linhas).`);
  return contas;
}

// Busca o saldo já calculado pelo Omie (nSaldoAtual) pra UMA conta, usando
// uma janela de até 89 dias terminando hoje. Não grava lançamento nenhum
// em omie_current_account_transactions -- só atualiza o saldo_atual da
// própria conta em omie_current_accounts, que é tudo que o card "Saldo
// dos Bancos" do dashboard precisa.
async function syncSaldoConta(conta) {
  const hoje = new Date();
  const inicio = new Date(hoje.getTime() - DIAS_JANELA_EXTRATO * 24 * 60 * 60 * 1000);

  const param = {
    nCodCC: conta.nCodCC,
    cCodIntCC: conta.cCodIntCC || '',
    dPeriodoInicial: paraDataBr(inicio.toISOString().slice(0, 10)),
    dPeriodoFinal: paraDataBr(hoje.toISOString().slice(0, 10)),
    cExibirApenasSaldo: 'S',
  };

  const resp = await omieCall(ENDPOINT_EXTRATO, CALL_EXTRATO, param);
  return {
    saldo_atual: resp.nSaldoAtual ?? null,
    saldo_disponivel: resp.nSaldoDisponivel ?? null,
  };
}

async function main() {
  assertEnv();
  const contas = await syncCadastroContas();

  console.log(`Buscando saldo de ${contas.length} contas...`);
  for (const conta of contas) {
    try {
      const { saldo_atual, saldo_disponivel } = await syncSaldoConta(conta);
      await supabaseUpsert('omie_current_accounts', [{
        omie_id: String(conta.nCodCC),
        saldo_atual,
        saldo_disponivel,
        saldo_atualizado_em: new Date().toISOString(),
      }], 'omie_id');
      console.log(`  -> [${conta.descricao}] saldo_atual = ${saldo_atual}`);
      // pequena pausa entre chamadas pra não estourar rate limit do Omie
      await new Promise(r => setTimeout(r, 400));
    } catch (err) {
      console.error(`  -> ERRO na conta [${conta.descricao} / ${conta.nCodCC}]: ${err.message}`);
      // continua pras próximas contas em vez de derrubar o sync inteiro
    }
  }
  console.log('Concluído. Saldo atualizado em todas as contas processadas.');
}

main().catch(err => {
  console.error('Sync falhou:', err);
  process.exit(1);
});
