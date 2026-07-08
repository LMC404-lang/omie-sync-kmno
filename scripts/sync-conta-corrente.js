/**
 * Sync de Conta Corrente (cadastro + saldo) da KMNO — Omie -> Supabase.
 *
 * Popula/atualiza:
 *   - omie_current_accounts             (cadastro das contas)
 *   - omie_current_account_transactions (extrato/lançamentos, opcional — ver FETCH_MOVIMENTOS)
 *
 * ATENÇÃO — precisa confirmar antes de rodar em produção:
 *   O nome exato do endpoint de Extrato ("financas/extratocc" / call "ListarExtrato")
 *   abaixo é o mais provável dado os campos de request/response que já confirmamos
 *   (nCodCC, cExibirApenasSaldo, nSaldoAtual, cFluxoCaixa, listaMovimentos), mas eu
 *   não consegui confirmar isso contra a documentação oficial (sem acesso à internet
 *   neste ambiente). CONFIRA em developer.omie.com.br -> módulo "Contas Correntes"
 *   -> "Extrato de Conta Corrente" antes de considerar isso pronto pra produção.
 *   Se o nome do endpoint/call estiver errado, o Omie deve responder com um erro
 *   claro de "chamada não encontrada" — ajuste ENDPOINT_EXTRATO/CALL_EXTRATO abaixo.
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

// Se true, além do cadastro das contas, também busca e grava o extrato de cada
// conta (mais chamadas de API — uma por conta). Se false, só atualiza o
// cadastro (omie_current_accounts) e deixa os lançamentos como estão.
//
// ATENÇÃO: false por padrão porque testei ao vivo (via pg_net direto no
// Supabase) e não achei o call certo do endpoint de extrato/lançamentos —
// ver README, seção "Status". Com true, vai logar erro em toda conta até
// isso ser corrigido. Só muda pra true depois de confirmar
// ENDPOINT_EXTRATO/CALL_EXTRATO contra a documentação real do Omie.
const FETCH_MOVIMENTOS = false;

// Quantos dias pra trás buscar no extrato, a partir de hoje. Usa a
// saldo_data da própria conta como início se ela for mais recente que isso
// (evita perder lançamentos antigos na primeira execução, sem pedir o
// histórico inteiro toda vez depois).
const DIAS_EXTRATO_FALLBACK = 120;

const ENDPOINT_CADASTRO = 'https://app.omie.com.br/api/v1/geral/contacorrente/';
const CALL_CADASTRO = 'ListarContasCorrentes';

// Ver aviso no topo do arquivo — confirmar antes de produção.
const ENDPOINT_EXTRATO = 'https://app.omie.com.br/api/v1/financas/extratocc/';
const CALL_EXTRATO = 'ListarExtrato';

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

async function syncExtratoConta(conta) {
  const hoje = new Date();
  const fallback = new Date(hoje.getTime() - DIAS_EXTRATO_FALLBACK * 24 * 60 * 60 * 1000);
  const dataInicioObj = conta.saldo_data
    ? new Date(paraDataIso(conta.saldo_data))
    : fallback;
  const dataInicio = dataInicioObj > fallback ? fallback : dataInicioObj; // usa a mais antiga das duas, pra não perder lançamento

  const param = {
    nCodCC: conta.nCodCC,
    cCodIntCC: conta.cCodIntCC || '',
    dPeriodoInicial: paraDataBr(dataInicio.toISOString().slice(0, 10)),
    dPeriodoFinal: paraDataBr(hoje.toISOString().slice(0, 10)),
    cExibirApenasSaldo: 'N', // "N" pra trazer listaMovimentos; "S" traria só o saldo, sem lançamentos
  };

  const resp = await omieCall(ENDPOINT_EXTRATO, CALL_EXTRATO, param);
  const movimentos = resp.listaMovimentos || [];

  const rows = movimentos.map(m => ({
    omie_id: String(m.nCodLancamento),
    cod_lanc: m.nCodLancamento,
    cod_int_lanc: m.cCodIntLanc || null,
    cod_agrup: m.nCodLancRelac || null,
    cod_cc: conta.nCodCC,
    dt_lanc: m.dDataLancamento ? paraDataIso(m.dDataLancamento) : null,
    dt_emissao: m.dDataLancamento ? paraDataIso(m.dDataLancamento) : null,
    valor_lanc: m.nValorDocumento ?? m.nSaldo ?? 0,
    cod_categoria: m.cCodCategoria || null,
    tipo: m.cTipoDocumento || null,
    num_doc: m.cNumero || null,
    cod_cliente: m.nCodCliente || null,
    cod_projeto: null,
    cod_departamento: null,
    cod_titulo: null,
    observacao: m.cObservacoes || null,
    origem: m.cOrigem || null,
    natureza: m.cNatureza || null,
    dt_conciliacao: m.dDataConciliacao ? paraDataIso(m.dDataConciliacao) : null,
    synced_at: new Date().toISOString(),
  }));

  await supabaseUpsert('omie_current_account_transactions', rows, 'omie_id');
  return rows.length;
}

async function main() {
  assertEnv();
  const contas = await syncCadastroContas();

  if (!FETCH_MOVIMENTOS) {
    console.log('FETCH_MOVIMENTOS=false — pulando extrato. Só cadastro foi atualizado.');
    return;
  }

  console.log(`Buscando extrato de ${contas.length} contas...`);
  let totalLancamentos = 0;
  for (const conta of contas) {
    try {
      const n = await syncExtratoConta(conta);
      totalLancamentos += n;
      console.log(`  -> [${conta.descricao}] ${n} lançamentos.`);
      // pequena pausa entre chamadas pra não estourar rate limit do Omie
      await new Promise(r => setTimeout(r, 400));
    } catch (err) {
      console.error(`  -> ERRO na conta [${conta.descricao} / ${conta.nCodCC}]: ${err.message}`);
      // continua pras próximas contas em vez de derrubar o sync inteiro
    }
  }
  console.log(`Concluído. Total de lançamentos processados: ${totalLancamentos}.`);
}

main().catch(err => {
  console.error('Sync falhou:', err);
  process.exit(1);
});
