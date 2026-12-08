import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const html = await readFile(new URL('./index.html', import.meta.url));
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
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in_em timestamptz;
  ALTER TABLE perfis ADD COLUMN IF NOT EXISTS token_preferencias uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN IF NOT EXISTS email_descadastrado_em timestamptz;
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
const token = process.env.MP_ACCESS_TOKEN?.trim() || process.env.IACOLABORATIVA?.trim();
const origem = 'https://ia-colaborativa.onrender.com';
const planos = { semanal:[12,7,'days'], mensal:[40,1,'months'], anual:[380,12,'months'] };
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
async function verificar(item) {
  const {referencia, assinatura, perfil} = item;
  await pool.query('UPDATE intencoes SET ultimo_check=now() WHERE referencia=$1',[referencia]);
  const invoices = await mercado('/authorized_payments/search?preapproval_id=' + encodeURIComponent(assinatura));
  for (const invoice of invoices.results || []) {
    if (invoice.preapproval_id !== assinatura || invoice.payment?.status !== 'approved' || !invoice.payment.id) continue;
    const payment = await mercado('/v1/payments/' + encodeURIComponent(invoice.payment.id));
    if (payment.status !== 'approved' || payment.currency_id !== 'BRL' ||
        Number(payment.transaction_amount) !== planos[perfil.plano][0] ||
        Number(payment.transaction_amount_refunded || 0) > 0 || !payment.date_approved) continue;
    // A única transação remove a intenção e cria o cadastro; notificações repetidas são inofensivas.
    await pool.query(`WITH confirmado AS (DELETE FROM intencoes WHERE referencia=$1 RETURNING perfil)
      INSERT INTO perfis(email,cnpj,uf,regime,segmento,plano,pagamento_id,pago_em,whatsapp,whatsapp_opt_in_em)
      SELECT perfil->>'email',perfil->>'cnpj',perfil->>'uf',perfil->>'regime',perfil->>'segmento',perfil->>'plano',$2,$3,perfil->>'whatsapp',(perfil->>'whatsapp_opt_in_em')::timestamptz
      FROM confirmado ON CONFLICT (pagamento_id) DO NOTHING`,[referencia,String(payment.id),payment.date_approved]);
    return;
  }
}
let verificando=false;
async function conferirPendentes() {
  if (!token || verificando) return;
  verificando=true;
  try {
    const {rows}=await pool.query(`SELECT referencia,assinatura,perfil FROM intencoes
      WHERE ultimo_check IS NULL OR ultimo_check < now()-interval '5 minutes'
      ORDER BY ultimo_check NULLS FIRST, criado_em LIMIT 20`);
    for(const item of rows) {
      try { await verificar(item); } catch { console.warn('Verificação de cobrança será repetida.'); }
    }
  } catch { console.warn('Fila de confirmação indisponível.'); }
  finally { verificando=false; }
}
setInterval(conferirPendentes,60000).unref();
const estados = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
http.createServer(async (req, res) => {
  const reply = (code, saved = false) => {
    res.writeHead(code, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
    res.end(JSON.stringify({saved}));
  };
  if (['GET','HEAD'].includes(req.method) && req.url.split('?')[0] === '/') {
    void conferirPendentes();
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
          : 'UPDATE perfis SET whatsapp_opt_in_em=NULL WHERE token_preferencias=$1';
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
    const {email,cnpj,uf,regime,segmento,plano,whatsapp,receber_whatsapp} = JSON.parse(Buffer.concat(chunks).toString()) ?? {};
    if (typeof email !== 'string' || email.length > 254 || !/^\S+@\S+\.\S+$/.test(email) ||
        typeof cnpj !== 'string' || !/^[0-9A-Z]{12}[0-9]{2}$/.test(cnpj) || !estados.includes(uf) ||
        !['Simples Nacional','Lucro Presumido','Lucro Real','MEI','Outro'].includes(regime) ||
        typeof segmento !== 'string' || !segmento.trim() || segmento.length > 150 ||
        !['semanal','mensal','anual'].includes(plano)) return reply(400);
    const optIn = receber_whatsapp === 'sim';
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
    const sub=await mercado('/preapproval',{
      reason:'IA Colaborativa - ' + plano, external_reference:referencia, payer_email:email,
      auto_recurring:{frequency,frequency_type,transaction_amount:valor,currency_id:'BRL'},
      back_url:origem+'/?retorno=assinatura', status:'pending'
    });
    const checkout=new URL(sub.init_point);
    if (!sub.id || checkout.protocol!=='https:' || !['www.mercadopago.com.br','www.mercadopago.com'].includes(checkout.hostname)) return reply(503);
    await pool.query('INSERT INTO intencoes(referencia,assinatura,perfil) VALUES($1,$2,$3)',[
      referencia,sub.id,JSON.stringify({email,cnpj,uf,regime,segmento:segmento.trim(),plano,whatsapp:numero,whatsapp_opt_in_em:optIn ? new Date().toISOString() : null})]);
    res.writeHead(201,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({checkout:checkout.href}));
  } catch (error) { reply(error instanceof SyntaxError ? 400 : 503); }
}).listen(Number(process.env.PORT || 10000), '0.0.0.0');
