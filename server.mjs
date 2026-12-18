import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const html = (await readFile(new URL('./index.html', import.meta.url), 'utf8')).replace('<span>Informativos para empresas</span></footer>', '<span>Informativos para empresas</span><span><a href="/privacidade">Privacidade</a> · <a href="/termos">Termos de Serviço</a></span></footer>');
const paginasPublicas = {"/privacidade":["Política de Privacidade","<p>A IA Colaborativa utiliza os dados de cadastro para administrar assinaturas e selecionar informativos tributários, contábeis e trabalhistas conforme o perfil da empresa.</p><h2>Dados tratados</h2><p>O cadastro solicita e-mail, CNPJ, UF, regime tributário, segmento e plano. O WhatsApp é opcional. São registrados também a confirmação do pagamento e as preferências de comunicação.</p><h2>Prestadores de serviço e dados do Google</h2><p>O Mercado Pago processa a cobrança e o Render hospeda o site e o banco de dados. A API do Gmail é utilizada, com autorização da conta remetente, para o envio de e-mails de confirmação. O aplicativo utiliza a permissão gmail.send, sem solicitar acesso de leitura à caixa postal. O identificador da mensagem enviada é registrado para controle. As credenciais ficam nas configurações do servidor. Os dados recebidos das APIs do Google não são utilizados para publicidade nem treinamento de modelos e seu uso está sujeito à <a href=\"https://developers.google.com/terms/api-services-user-data-policy\">Política de Dados de Usuários dos Serviços de API do Google</a>, inclusive aos requisitos de uso limitado aplicáveis.</p><h2>Retenção e direitos</h2><p>Os dados são mantidos conforme a necessidade de prestação do serviço e as obrigações aplicáveis. Solicitações de acesso, correção, exclusão e demais direitos de proteção de dados podem ser encaminhadas ao atendimento. O titular da conta remetente pode revogar a autorização do Gmail nas configurações da conta Google.</p><h2>Preferências</h2><p>É possível solicitar a interrupção dos envios por e-mail ou WhatsApp. Interromper os envios não cancela automaticamente a assinatura.</p><h2>Contato</h2><p><a href=\"mailto:hyllannacsc@gmail.com\">E-mail de atendimento</a> ou <a href=\"https://wa.me/5562993496345\">WhatsApp de atendimento</a>.</p>"],"/termos":["Termos de Serviço","<h2>Serviço</h2><p>A IA Colaborativa oferece informativos tributários, contábeis e trabalhistas por e-mail, com envio programado diariamente às 9h, horário de Brasília. O WhatsApp ainda não está disponível. Registrar interesse não autoriza cobranças adicionais nem ativa envios.</p><h2>Planos e pagamentos</h2><p>Os planos oferecidos são semanal (R$ 12), mensal (R$ 40) e anual (R$ 380), com cobrança recorrente conforme o plano escolhido e as informações do checkout do Mercado Pago. Primeira semana grátis só por e-mail. Após 7 dias, cobrança automática de R$ 12 por semana. Para evitar a primeira cobrança, cancele a assinatura no Mercado Pago antes do fim do teste. O teste começa com a autorização da nova assinatura semanal. Nos demais planos, o cadastro é efetivado após aprovação da primeira cobrança.</p><h2>Atendimento</h2><p>Para dúvidas, cancelamentos e solicitações de reembolso, utilize o <a href=\"https://wa.me/5562993496345\">WhatsApp de atendimento</a> ou o <a href=\"mailto:hyllannacsc@gmail.com\">e-mail de atendimento</a>. Os direitos legais aplicáveis são preservados. Interromper o recebimento dos informativos não cancela a assinatura.</p><h2>Natureza do conteúdo</h2><p>Os informativos têm caráter informativo e não substituem a análise das circunstâncias específicas de cada empresa.</p><h2>Privacidade</h2><p>Consulte a <a href=\"/privacidade\">Política de Privacidade</a>.</p>"]};

const pool = new pg.Pool({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000});
await pool.query(`CREATE TABLE IF NOT EXISTS perfis (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  criado_em timestamptz NOT NULL DEFAULT now(),
  email text NOT NULL, cnpj text NOT NULL, uf text NOT NULL,
  regime text NOT NULL, segmento text NOT NULL, plano text NOT NULL
)`);
await pool.query(`ALTER TABLE perfis ADD COLUMN IF NOT EXISTS pagamento_id text,
  ADD COLUMN IF NOT EXISTS pago_em timestamptz,
  ADD COLUMN IF NOT EXISTS whatsapp text,
  ADD COLUMN IF NOT EXISTS whatsapp_interesse_em timestamptz,
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in_em timestamptz;
  ALTER TABLE perfis ADD COLUMN IF NOT EXISTS token_preferencias uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN IF NOT EXISTS email_descadastrado_em timestamptz;
  ALTER TABLE perfis ADD COLUMN IF NOT EXISTS assinatura_mp_id text,
    ADD COLUMN IF NOT EXISTS assinatura_estado text,
    ADD COLUMN IF NOT EXISTS assinatura_verificada_em timestamptz,
    ADD COLUMN IF NOT EXISTS assinatura_tentativa_em timestamptz,
    ADD COLUMN IF NOT EXISTS assinatura_paga_ate timestamptz;
  CREATE TABLE IF NOT EXISTS oferta_semanal (id text PRIMARY KEY, reservado boolean NOT NULL DEFAULT false, verificado_em timestamptz NOT NULL DEFAULT now());
  ALTER TABLE perfis ADD COLUMN IF NOT EXISTS teste_ate timestamptz;
  CREATE UNIQUE INDEX IF NOT EXISTS teste_assinatura_unica ON perfis(assinatura_mp_id) WHERE teste_ate IS NOT NULL;
  CREATE OR REPLACE VIEW testes_semanais AS
    SELECT email,cnpj,uf,regime,segmento,plano,token_preferencias::text AS preferencia,
      assinatura_verificada_em,teste_ate, email_descadastrado_em IS NULL AS recebe_email,
      COALESCE(assinatura_estado='teste' AND now()<teste_ate AND
      assinatura_verificada_em BETWEEN now()-interval '5 minutes' AND now(),false) AS vigente
    FROM perfis WHERE teste_ate IS NOT NULL AND plano='semanal' AND pago_em IS NULL AND pagamento_id IS NULL;
  CREATE OR REPLACE VIEW informativos_elegibilidade AS
    SELECT criado_em,email,cnpj,uf,regime,segmento,plano,pago_em,
      vigente AND email_descadastrado_em IS NULL AS recebe_email,
      vigente AND plano IN ('semanal_whatsapp','mensal_whatsapp','anual_whatsapp')
        AND whatsapp_opt_in_em IS NOT NULL AND whatsapp IS NOT NULL AS recebe_whatsapp,
      token_preferencias::text AS preferencia,
      assinatura_estado,assinatura_verificada_em,assinatura_paga_ate,vigente
    FROM (
      SELECT p.*, COALESCE(assinatura_estado='ativa'
        AND assinatura_verificada_em BETWEEN now()-interval '5 minutes' AND now()
        AND now()<assinatura_paga_ate,false) AS vigente
      FROM perfis p WHERE pagamento_id IS NOT NULL AND pago_em IS NOT NULL
    ) AS assinaturas;
  CREATE UNIQUE INDEX IF NOT EXISTS perfis_preferencias ON perfis(token_preferencias);
  CREATE OR REPLACE VIEW relatorio_assinantes AS
    SELECT criado_em,email,cnpj,uf,regime,segmento,plano,pago_em,
      email_descadastrado_em IS NULL AS recebe_email,
      whatsapp_opt_in_em IS NOT NULL AS recebe_whatsapp
    FROM perfis WHERE pagamento_id IS NOT NULL AND pago_em IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS perfis_pagamento ON perfis(pagamento_id);
  CREATE TABLE IF NOT EXISTS intencoes (
    referencia uuid PRIMARY KEY, assinatura text UNIQUE NOT NULL, ultimo_check timestamptz,
    criado_em timestamptz NOT NULL DEFAULT now(), perfil jsonb NOT NULL
  )`);
await pool.query(`CREATE TABLE IF NOT EXISTS confirmacoes_email (
  perfil_id bigint PRIMARY KEY REFERENCES perfis(id),
  estado text NOT NULL DEFAULT 'pendente',
  proxima_tentativa timestamptz NOT NULL DEFAULT now(),
  mensagem_id text
)`);
const copiaOculta = 'hyllannacsc@gmail.com';
function montarMensagem({perfil_id, email, plano}) {
  // O endereço cadastrado precisa representar exatamente uma caixa postal.
  if (!/^[^\s,;<>:"\\@()]+@[^\s,;<>:"\\@()]+\.[^\s,;<>:"\\@()]+$/u.test(email)) throw Error('Endereço inválido');
  const texto = [
    'Olá!', '',
    'Confirmamos seu pagamento. Sua assinatura do plano ' + plano.replace('_whatsapp',' + WhatsApp') + ' da IA Colaborativa está ativa.', '',
    'O envio dos informativos é programado para todos os dias, às 9h (horário de Brasília). Você receberá por e-mail as atualizações selecionadas para o perfil da sua empresa.', '',
    'Obrigada por assinar!', 'Equipe IA Colaborativa'
  ].join('\r\n');
  const titulo = Buffer.from('Assinatura confirmada | IA Colaborativa').toString('base64');
  return Buffer.from([
    'From: IA Colaborativa <' + copiaOculta + '>', 'To: ' + email,
    'Bcc: ' + copiaOculta, 'Subject: =?UTF-8?B?' + titulo + '?=',
    'Message-ID: <confirmacao-' + perfil_id + '@ia-colaborativa.onrender.com>',
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    Buffer.from(texto).toString('base64').match(/.{1,76}/g).join('\r\n')
  ].join('\r\n')).toString('base64url');
}
let enviando = false;
async function enviarConfirmacoes() {
  const {GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN} = process.env;
  if (enviando || !GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) return;
  enviando = true;
  try {
    const {rows} = await pool.query(`SELECT c.perfil_id,p.email,p.plano FROM confirmacoes_email c
      JOIN perfis p ON p.id=c.perfil_id WHERE c.estado='pendente' AND c.proxima_tentativa<=now()
      ORDER BY c.perfil_id LIMIT 30`);
    if (!rows.length) return;
    const auth = await fetch('https://oauth2.googleapis.com/token', {
      method:'POST', signal:AbortSignal.timeout(12000),
      body:new URLSearchParams({client_id:GMAIL_CLIENT_ID?.trim(),client_secret:GMAIL_CLIENT_SECRET?.trim(),
        refresh_token:GMAIL_REFRESH_TOKEN?.trim(),grant_type:'refresh_token'})
    });
    if (!auth.ok) throw Error('Autorização indisponível');
    const {access_token} = await auth.json();
    for (const row of rows) {
      const claim = await pool.query("UPDATE confirmacoes_email SET estado='em_envio' WHERE perfil_id=$1 AND estado='pendente' RETURNING perfil_id",[row.perfil_id]);
      if (!claim.rowCount) continue;
      try {
        const envio = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method:'POST',signal:AbortSignal.timeout(15000),
          headers:{Authorization:'Bearer ' + access_token,'Content-Type':'application/json'},
          body:JSON.stringify({raw:montarMensagem(row)})
        });
        if ([401,403,429].includes(envio.status)) {
          await pool.query("UPDATE confirmacoes_email SET estado='pendente',proxima_tentativa=now()+interval '5 minutes' WHERE perfil_id=$1",[row.perfil_id]);
          break;
        }
        if (!envio.ok) throw Error('Envio não confirmado');
        const {id} = await envio.json();
        if (!id) throw Error('Envio sem comprovante');
        await pool.query("UPDATE confirmacoes_email SET estado='enviado',mensagem_id=$2 WHERE perfil_id=$1",[row.perfil_id,id]);
      } catch {
        // Em caso de resposta incerta, conferir o Message-ID nos enviados antes de repetir.
        await pool.query("UPDATE confirmacoes_email SET estado='revisar' WHERE perfil_id=$1",[row.perfil_id]);
        console.warn('Confirmação de assinatura requer conferência',row.perfil_id);
      }
    }
  } catch { console.warn('Fila de e-mails de confirmação indisponível.'); }
  finally { enviando = false; }
}
setInterval(enviarConfirmacoes,60000).unref();

async function testarGmail() {
  const teste = process.env.IA_TESTE_GMAIL;
  if (!teste || !/^[a-zA-Z0-9_-]{1,60}$/.test(teste)) return;
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS testes_gmail (
      referencia text PRIMARY KEY, estado text NOT NULL DEFAULT 'iniciado',
      criado_em timestamptz DEFAULT now(), mensagem_id text
    )`);
    const claim = await pool.query("INSERT INTO testes_gmail(referencia) VALUES($1) ON CONFLICT DO NOTHING RETURNING referencia",[teste]);
    if (!claim.rowCount) return;
    const {GMAIL_CLIENT_ID,GMAIL_CLIENT_SECRET,GMAIL_REFRESH_TOKEN} = process.env;
    const auth = await fetch('https://oauth2.googleapis.com/token',{
      method:'POST',signal:AbortSignal.timeout(12000),
      body:new URLSearchParams({client_id:GMAIL_CLIENT_ID?.trim(),client_secret:GMAIL_CLIENT_SECRET?.trim(),
        refresh_token:GMAIL_REFRESH_TOKEN?.trim(),grant_type:'refresh_token'})
    });
    if (!auth.ok) {
      const erro = (await auth.json().catch(()=>({}))).error;
      const conhecidos = ['invalid_grant','invalid_client','invalid_request','unauthorized_client','unsupported_grant_type','invalid_scope'];
      console.warn('TESTE_GMAIL autorizacao HTTP',auth.status, conhecidos.includes(erro) ? erro : 'outro');
      await pool.query("UPDATE testes_gmail SET estado='falha_autorizacao' WHERE referencia=$1",[teste]);
      return;
    }
    const {access_token} = await auth.json();
    if (!access_token) throw Error('token ausente');
    const assunto = Buffer.from('TESTE | Boas-vindas IA Colaborativa').toString('base64');
    const corpo = Buffer.from('Olá, Hy!\r\n\r\nEste é um teste do envio automático da IA Colaborativa pelo servidor. Nenhum pagamento foi realizado e nenhuma assinatura foi criada.\r\n\r\nModelo de boas-vindas: após a confirmação da primeira cobrança, o assinante recebe a confirmação do plano e a informação de que os informativos são programados diariamente às 9h (horário de Brasília).\r\n\r\nEquipe IA Colaborativa').toString('base64').match(/.{1,76}/g).join('\r\n');
    const raw = Buffer.from(['From: IA Colaborativa <'+copiaOculta+'>','To: '+copiaOculta,'Subject: =?UTF-8?B?'+assunto+'?=','Message-ID: <teste-'+teste+'@ia-colaborativa.onrender.com>','MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',corpo].join('\r\n')).toString('base64url');
    const envio = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',{
      method:'POST',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+access_token,'Content-Type':'application/json'},
      body:JSON.stringify({raw})
    });
    if (!envio.ok) {
      console.warn('TESTE_GMAIL envio HTTP',envio.status);
      await pool.query("UPDATE testes_gmail SET estado='falha_envio' WHERE referencia=$1",[teste]);
      return;
    }
    const {id} = await envio.json();
    if (!id) throw Error('comprovante ausente');
    await pool.query("UPDATE testes_gmail SET estado='enviado',mensagem_id=$2 WHERE referencia=$1",[teste,id]);
    console.info('TESTE_GMAIL enviado com sucesso');
    const {rows} = await pool.query(`SELECT (SELECT count(*) FROM intencoes) AS intencoes,
      (SELECT count(*) FROM perfis WHERE pagamento_id IS NOT NULL AND pago_em IS NOT NULL) AS pagos,
      (SELECT count(*) FROM confirmacoes_email WHERE estado='pendente') AS pendentes,
      (SELECT count(*) FROM confirmacoes_email WHERE estado='enviado') AS enviados,
      (SELECT count(*) FROM confirmacoes_email WHERE estado IN ('em_envio','revisar')) AS revisar`);
    console.info('TESTE_GMAIL totais',JSON.stringify(rows[0]));
  } catch { console.warn('TESTE_GMAIL inconclusivo; conferir antes de repetir'); }
}
void testarGmail();

const token = process.env.MP_ACCESS_TOKEN?.trim() || process.env.IACOLABORATIVA?.trim();
const origem = 'https://ia-colaborativa.onrender.com';
const planos = { semanal:[12,7,'days'], mensal:[40,1,'months'], anual:[380,12,'months'],
  semanal_whatsapp:[14.92,7,'days'], mensal_whatsapp:[52.65,1,'months'], anual_whatsapp:[531.80,12,'months'] };
// Keep sales closed until the production sender and delivery workflow are verified.
const vendasWhatsAppAtivas = false;
async function mercado(path, body) {
  const response = await fetch('https://api.mercadopago.com' + path, {
    method:body ? 'POST' : 'GET', signal:AbortSignal.timeout(12000),
    headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},
    body:body ? JSON.stringify(body) : undefined
  });
  if (!response.ok) {
    console.warn('Mercado Pago: HTTP', response.status, body ? 'ao iniciar assinatura' : 'ao consultar cobrança');
    throw Error('Consulta ao Mercado Pago indisponível');
  }
  return response.json();
}
function planoValido(p){
 const a=p.auto_recurring;
 return p.status==='active' && a?.frequency===7 && a.frequency_type==='days' &&
 Number(a.transaction_amount)===12 && a.currency_id==='BRL' &&
 a.free_trial?.frequency===7 && a.free_trial.frequency_type==='days';
}
async function conferirPlano(id){
 const p=await mercado('/preapproval_plan/'+encodeURIComponent(id));
 if(p.id!==id || !planoValido(p) || !p.init_point)throw Error('Condições não confirmadas');
 const url=new URL(p.init_point);
 if(url.protocol!=='https:'||!['www.mercadopago.com.br','www.mercadopago.com'].includes(url.hostname)||url.searchParams.get('preapproval_plan_id')!==id)throw Error('Link não validado');
 return p;
}
async function criarPlano(){
 const p=await mercado('/preapproval_plan',{
 reason:'IA Colaborativa - Semanal por e-mail',
 auto_recurring:{frequency:7,frequency_type:'days',transaction_amount:12,currency_id:'BRL',free_trial:{frequency:7,frequency_type:'days'}},
 back_url:origem+'/?retorno=assinatura'
 });
 if(!p.id)throw Error('Plano indisponível');
 return conferirPlano(p.id);
}
async function prepararOferta(){
 if(!token)return;
 try{
 const {rows}=await pool.query('SELECT id FROM oferta_semanal WHERE NOT reservado LIMIT 1');
 const plano=rows.length?await conferirPlano(rows[0].id):await criarPlano();
 await pool.query('INSERT INTO oferta_semanal(id) VALUES($1) ON CONFLICT(id) DO UPDATE SET verificado_em=now()',[plano.id]);
 console.log('Oferta semanal confirmada: 7 dias gratuitos, BRL 12 a cada 7 dias');
 }catch{console.warn('Oferta semanal indisponível: condições do plano não confirmadas');}
}
void prepararOferta();
async function obterPlano(){
 const {rows}=await pool.query('UPDATE oferta_semanal SET reservado=true WHERE id=(SELECT id FROM oferta_semanal WHERE NOT reservado LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id');
 return rows.length?conferirPlano(rows[0].id):criarPlano();
}
function limiteTeste(sub){
 const inicio=Date.parse(sub.date_created), fim=Date.parse(sub.next_payment_date);
 const teto=inicio+7*86400000;
 if(sub.status!=='authorized'||!(inicio<=Date.now())||!(fim>=teto-60000)||!(teto>Date.now()))return null;
 return new Date(Math.min(fim,teto));
}
async function verificar(item) {
  const {referencia, perfil} = item;
  let assinatura=item.assinatura;
  await pool.query('UPDATE intencoes SET ultimo_check=now() WHERE referencia=$1',[referencia]);
  if(perfil.planoTeste){
    if(perfil.plano!=='semanal')return;
    if(assinatura===perfil.planoTeste){
      const busca=await mercado('/preapproval/search?preapproval_plan_id='+encodeURIComponent(assinatura));
      const candidatas=(busca.results||[]).filter(s=>s.preapproval_plan_id===assinatura && s.status==='authorized');
      if(candidatas.length!==1 || !candidatas[0].id)return;
      assinatura=candidatas[0].id;
    }
    const sub=await mercado('/preapproval/'+encodeURIComponent(assinatura));
    if(sub.id!==assinatura||sub.preapproval_plan_id!==perfil.planoTeste)return;
    if(sub.status==='authorized' && (Number(sub.auto_recurring?.transaction_amount)!==12 || sub.auto_recurring?.currency_id!=='BRL'||sub.auto_recurring?.frequency!==7||sub.auto_recurring?.frequency_type!=='days'))return;
    const fim=limiteTeste(sub);
    if(fim){
      await pool.query(`WITH origem AS (UPDATE intencoes SET assinatura=$2 WHERE referencia=$1 RETURNING perfil)
       INSERT INTO perfis(email,cnpj,uf,regime,segmento,plano,assinatura_mp_id,assinatura_estado,assinatura_verificada_em,teste_ate)
       SELECT perfil->>'email',perfil->>'cnpj',perfil->>'uf',perfil->>'regime',perfil->>'segmento','semanal',$2,'teste',now(),$3 FROM origem
       ON CONFLICT (assinatura_mp_id) WHERE teste_ate IS NOT NULL DO UPDATE
       SET assinatura_estado='teste',assinatura_verificada_em=now(),teste_ate=least(perfis.teste_ate,excluded.teste_ate)
       WHERE perfis.pagamento_id IS NULL`,[referencia,assinatura,fim]);
      return;
    }
    await pool.query("UPDATE perfis SET assinatura_estado='inativa',assinatura_verificada_em=now() WHERE assinatura_mp_id=$1 AND teste_ate IS NOT NULL AND pagamento_id IS NULL",[assinatura]);
    if(sub.status!=='authorized')return;
  }
  const invoices = await mercado('/authorized_payments/search?preapproval_id=' + encodeURIComponent(assinatura));
  for (const invoice of invoices.results || []) {
    if (invoice.preapproval_id !== assinatura || invoice.payment?.status !== 'approved' || !invoice.payment.id) continue;
    const payment = await mercado('/v1/payments/' + encodeURIComponent(invoice.payment.id));
    if (payment.status !== 'approved' || payment.currency_id !== 'BRL' ||
        Number(payment.transaction_amount) !== planos[perfil.plano][0] ||
        Number(payment.transaction_amount_refunded || 0) > 0 || !payment.date_approved) continue;
    if(perfil.planoTeste){
      const convertido=await pool.query(`WITH pago AS (
        UPDATE perfis SET pagamento_id=$2,pago_em=$3,assinatura_estado=NULL,assinatura_verificada_em=NULL
        WHERE assinatura_mp_id=$4 AND teste_ate IS NOT NULL AND pagamento_id IS NULL RETURNING id
      ), limpar AS (DELETE FROM intencoes WHERE referencia=$1 AND EXISTS(SELECT 1 FROM pago))
      INSERT INTO confirmacoes_email(perfil_id) SELECT id FROM pago RETURNING perfil_id`,[referencia,String(payment.id),payment.date_approved,assinatura]);
      if(convertido.rowCount){void enviarConfirmacoes();return;}
    }
    // A única transação remove a intenção e cria o cadastro; notificações repetidas são inofensivas.
    await pool.query(`WITH confirmado AS (DELETE FROM intencoes WHERE referencia=$1 RETURNING perfil), cadastrado AS (
      INSERT INTO perfis(email,cnpj,uf,regime,segmento,plano,pagamento_id,pago_em,whatsapp,whatsapp_opt_in_em,assinatura_mp_id,whatsapp_interesse_em)
      SELECT perfil->>'email',perfil->>'cnpj',perfil->>'uf',perfil->>'regime',perfil->>'segmento',perfil->>'plano',$2,$3,perfil->>'whatsapp',(perfil->>'whatsapp_opt_in_em')::timestamptz,$4,(perfil->>'whatsapp_interesse_em')::timestamptz
      FROM confirmado ON CONFLICT (pagamento_id) DO NOTHING RETURNING id)
      INSERT INTO confirmacoes_email(perfil_id) SELECT id FROM cadastrado`,[referencia,String(payment.id),payment.date_approved,assinatura]);
    void enviarConfirmacoes();
    return;
  }
}
let verificando=false;
async function conferirPendentes() {
  if (!token || verificando) return;
  verificando=true;
  try {
    const {rows}=await pool.query(`SELECT referencia,assinatura,perfil FROM intencoes
      WHERE ultimo_check IS NULL OR ultimo_check < now()-CASE WHEN perfil->>'planoTeste' IS NOT NULL AND criado_em>now()-interval '8 days' THEN interval '2 minutes' ELSE interval '5 minutes' END
      ORDER BY ultimo_check NULLS FIRST, criado_em LIMIT 20`);
    for(const item of rows) {
      try { await verificar(item); } catch { console.warn('Verificação de cobrança será repetida.'); }
    }
  } catch { console.warn('Fila de confirmação indisponível.'); }
  finally { verificando=false; }
}
setInterval(conferirPendentes,60000).unref();

function fimDaCobertura(valor,plano){
 const d=new Date(valor), regra=Object.hasOwn(planos,plano)?planos[plano]:null;
 if(!regra || !valor || !Number.isFinite(d.getTime())) return null;
 if(regra[2]==='days') d.setUTCDate(d.getUTCDate()+regra[1]);
 else {
  const dia=d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth()+regra[1]);
  d.setUTCDate(Math.min(dia,new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate()));
 }
 return d;
}
function pagamentoValido(pay,id,plano){
 return String(pay?.id)===String(id) && pay.status==='approved' && pay.currency_id==='BRL' &&
  Number(pay.transaction_amount)===planos[plano][0] && Number(pay.transaction_amount_refunded??0)===0 &&
  Number.isFinite(Date.parse(pay.date_approved)) && Date.parse(pay.date_approved)<=Date.now();
}
async function estadoDaAssinatura(row){
 const firstId=String(row.pagamento_id);
 if(!/^\d+$/.test(firstId)||!Object.hasOwn(planos,row.plano)) return ['inconclusiva',null,null];
 let id=row.assinatura_mp_id||null;
 if(!id){
  const f=await mercado('/authorized_payments/search?payment_id='+encodeURIComponent(firstId));
  const ids=[...new Set((f.results||[]).filter(x=>String(x.payment?.id)===firstId&&typeof x.preapproval_id==='string').map(x=>x.preapproval_id))];
  if(ids.length!==1)return ['inconclusiva',null,null];
  [id]=ids;
 }
 if(!/^[a-zA-Z0-9_-]{10,100}$/.test(id)) return ['inconclusiva',null,null];
 const sub=await mercado('/preapproval/'+encodeURIComponent(id));
 if(String(sub.id)!==id) return ['inconclusiva',null,null];
 if(['cancelled','canceled','paused','pending','expired'].includes(sub.status))return [sub.status,null,id];
 if(sub.auto_recurring?.end_date && !(Date.parse(sub.auto_recurring.end_date)>Date.now())) return ['expired',null,id];
 if(sub.status!=='authorized') return ['inconclusiva',null,id];
 async function aprova(pid){
  const pay=await mercado('/v1/payments/'+encodeURIComponent(pid));
  if(!pagamentoValido(pay,pid,row.plano))return null;
  const fim=fimDaCobertura(pay.date_approved,row.plano);
  const limite=sub.auto_recurring?.end_date;
  return fim && limite && Date.parse(limite)<fim.getTime()?new Date(limite):fim;
 }
 const firstEnd=await aprova(firstId);
 if(firstEnd && firstEnd>Date.now())return ['ativa',firstEnd,id];
 const f=await mercado('/authorized_payments/search?preapproval_id='+encodeURIComponent(id)+'&limit=25');
 const candidatas=(f.results||[]).filter(x=>x.preapproval_id===id&&x.payment?.status==='approved'&&/^\d+$/.test(String(x.payment.id))&&String(x.payment.id)!==firstId)
  .sort((a,b)=>(Date.parse(b.debit_date??b.date_created)||0)-(Date.parse(a.debit_date??a.date_created)||0));
 for(const x of candidatas.slice(0,5)){const fim=await aprova(x.payment.id);if(fim&&fim>Date.now())return ['ativa',fim,id];}
 return ['sem_pagamento_vigente',null,id];
}
let consultandoVigencia=false;
async function atualizarVigencias(){
 if(!token||consultandoVigencia)return;
 consultandoVigencia=true;
 try {
  const {rows}=await pool.query("SELECT id,plano,pagamento_id,assinatura_mp_id FROM perfis WHERE pagamento_id IS NOT NULL AND pago_em IS NOT NULL AND (assinatura_tentativa_em IS NULL OR assinatura_tentativa_em < now()-interval '3 minutes') ORDER BY assinatura_tentativa_em NULLS FIRST,id LIMIT 8");
  for(const row of rows){
   await pool.query('UPDATE perfis SET assinatura_tentativa_em=now() WHERE id=$1',[row.id]);
   try{
    const [estado,ate,id]=await estadoDaAssinatura(row);
    await pool.query("UPDATE perfis SET assinatura_estado=$2,assinatura_paga_ate=$3,assinatura_mp_id=COALESCE($4,assinatura_mp_id),assinatura_verificada_em=now() WHERE id=$1",[row.id,estado,ate,id]);
   }catch{
    await pool.query("UPDATE perfis SET assinatura_estado='inconclusiva',assinatura_verificada_em=NULL WHERE id=$1",[row.id]);
    console.warn('Vigência: consulta incompleta; envio deve aguardar.');
   }
  }
 }catch{console.warn('Vigência: fila indisponível.');}
 finally{consultandoVigencia=false;}
}
setInterval(atualizarVigencias,60000).unref();
void atualizarVigencias();

const estados = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
http.createServer(async (req, res) => {
  const reply = (code, saved = false) => {
    res.writeHead(code, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
    res.end(JSON.stringify({saved}));
  };
  const pagina = Object.hasOwn(paginasPublicas, req.url.split('?')[0]) ? paginasPublicas[req.url.split('?')[0]] : null;
  if (pagina && ['GET','HEAD'].includes(req.method)) {
    const [titulo, corpo] = pagina;
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8','X-Content-Type-Options':'nosniff'});
    return res.end('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+titulo+' | IA Colaborativa</title><style>body{background:#faf7fc;color:#32203f;font:16px/1.65 system-ui,sans-serif;margin:0}main{max-width:760px;margin:auto;padding:32px 24px 60px}a{color:#663e85}h1{line-height:1.2}h2{font-size:1.2rem;margin-top:1.8em}</style><main><a href="/">IA Colaborativa · Voltar ao site</a><h1>'+titulo+'</h1>'+corpo+'</main></html>');
  }
  if (['GET','HEAD'].includes(req.method) && req.url.split('?')[0] === '/') {
    void conferirPendentes();
    void atualizarVigencias();
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    return res.end(html);
  }
  const preferencias = /^\/preferencias\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(req.url);
  if (preferencias && ['GET','POST'].includes(req.method)) {
    try {
      let confirmado = false;
      if (req.method === 'POST') {
        if (req.headers.origin !== origem) return reply(403);
        let body = '';
        for await (const chunk of req) {
          body += chunk.toString();
          if (body.length > 256) return reply(413);
        }
        const canal = new URLSearchParams(body).get('canal');
        if (!['email','whatsapp'].includes(canal)) return reply(400);
        const update = canal === 'email'
          ? 'UPDATE perfis SET email_descadastrado_em=COALESCE(email_descadastrado_em,now()) WHERE token_preferencias=$1'
          : 'UPDATE perfis SET whatsapp_opt_in_em=NULL,whatsapp_interesse_em=NULL WHERE token_preferencias=$1';
        const result = await pool.query(update,[preferencias[1]]);
        if (!result.rowCount) return reply(404);
        confirmado = true;
      } else {
        const result = await pool.query('SELECT 1 FROM perfis WHERE token_preferencias=$1',[preferencias[1]]);
        if (!result.rowCount) return reply(404);
      }
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"});
      return res.end(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preferências | IA Colaborativa</title><main style="max-width:440px;margin:12vh auto;padding:24px;font:17px/1.5 system-ui;color:#32203f"><b>IA Colaborativa</b><h1>Preferências de envio</h1>${confirmado ? '<p>O envio foi interrompido no canal escolhido.</p>' : '<p>Escolha o canal em que deseja parar de receber informativos. Sua assinatura continua ativa.</p>'}<form method="post"><p><button name="canal" value="email">Parar envios por e-mail</button></p><p><button name="canal" value="whatsapp">Parar envios pelo WhatsApp</button></p></form></main></html>`);
    } catch { return reply(503); }
  }
  if (req.method !== 'POST' || req.url !== '/api/perfil') return reply(404);
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415);
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 8192) return reply(413);
      chunks.push(chunk);
    }
    const {email,cnpj,uf,regime,segmento,plano:periodo,whatsapp,receber_whatsapp,oferta,canal='email'} = JSON.parse(Buffer.concat(chunks).toString()) ?? {};
    if (typeof email !== 'string' || email.length > 254 || !/^\S+@\S+\.\S+$/.test(email) ||
        typeof cnpj !== 'string' || !/^[0-9A-Z]{12}[0-9]{2}$/.test(cnpj) || !estados.includes(uf) ||
        !['Simples Nacional','Lucro Presumido','Lucro Real','MEI','Outro'].includes(regime) ||
        typeof segmento !== 'string' || !segmento.trim() || segmento.length > 150 ||
        !['semanal','mensal','anual'].includes(periodo) || !['email','interesse','whatsapp'].includes(canal)) return reply(400);
    const optIn = canal === 'whatsapp';
    if ((optIn || receber_whatsapp === 'sim') && !vendasWhatsAppAtivas) return reply(409);
    if (optIn !== (receber_whatsapp === 'sim')) return reply(400);
    const plano = optIn ? periodo+'_whatsapp' : periodo;
    let numero = null;
    if (optIn) {
      if (typeof whatsapp !== 'string' || !/^[+0-9 ()-]{10,24}$/.test(whatsapp)) return reply(400);
      const digits = whatsapp.replace(/\D/g,'');
      numero = digits.length <= 11 ? '55' + digits : digits;
      if (!/^55[1-9][1-9][2-9]\d{7,8}$/.test(numero)) return reply(400);
    }
    if (!token) return reply(503);
    const referencia = randomUUID();
    const [valor,frequency,frequency_type]=planos[plano];
    const teste=plano==='semanal';
    if(teste && (oferta!=='7dias'||canal!=='email')) return reply(409);
    if(teste && req.headers.origin!==origem)return reply(403);
    const sub=teste ? await obterPlano() : await mercado('/preapproval',{
      reason:'IA Colaborativa - ' + periodo + (optIn ? ' + WhatsApp' : ''), external_reference:referencia, payer_email:email,
      auto_recurring:{frequency,frequency_type,transaction_amount:valor,currency_id:'BRL'},
      back_url:origem+'/?retorno=assinatura', status:'pending'
    });
    if(teste && !planoValido(sub)) return reply(503);
    const checkout=new URL(sub.init_point);
    if(teste && checkout.searchParams.get('preapproval_plan_id')!==sub.id) return reply(503);
    if (!sub.id || checkout.protocol!=='https:' || !['www.mercadopago.com.br','www.mercadopago.com'].includes(checkout.hostname)) return reply(503);
    await pool.query('INSERT INTO intencoes(referencia,assinatura,perfil) VALUES($1,$2,$3)',[
      referencia,sub.id,JSON.stringify({email,cnpj,uf,regime,segmento:segmento.trim(),plano,planoTeste:teste?sub.id:null,whatsapp_interesse_em:canal==="interesse" ? new Date().toISOString() : null,whatsapp:numero,whatsapp_opt_in_em:optIn ? new Date().toISOString() : null})]);
    res.writeHead(201,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({checkout:checkout.href}));
  } catch (error) { reply(error instanceof SyntaxError ? 400 : 503); }
}).listen(Number(process.env.PORT || 10000), '0.0.0.0');
