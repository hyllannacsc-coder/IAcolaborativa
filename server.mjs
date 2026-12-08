import http from 'node:http';
import {readFile} from 'node:fs/promises';
import pg from 'pg';

const html = await readFile(new URL('./index.html', import.meta.url));
const pool = new pg.Pool({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000});
await pool.query(`CREATE TABLE IF NOT EXISTS perfis (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  criado_em timestamptz NOT NULL DEFAULT now(),
  email text NOT NULL, cnpj text NOT NULL, uf text NOT NULL,
  regime text NOT NULL, segmento text NOT NULL, plano text NOT NULL
)`);
const estados = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
http.createServer(async (req, res) => {
  const reply = (code, saved = false) => {
    res.writeHead(code, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
    res.end(JSON.stringify({saved}));
  };
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    return res.end(html);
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
    const {email,cnpj,uf,regime,segmento,plano} = JSON.parse(Buffer.concat(chunks).toString()) ?? {};
    if (typeof email !== 'string' || email.length > 254 || !/^\S+@\S+\.\S+$/.test(email) ||
        typeof cnpj !== 'string' || !/^[0-9A-Z]{12}[0-9]{2}$/.test(cnpj) || !estados.includes(uf) ||
        !['Simples Nacional','Lucro Presumido','Lucro Real','MEI','Outro'].includes(regime) ||
        typeof segmento !== 'string' || !segmento.trim() || segmento.length > 150 ||
        !['semanal','mensal','anual'].includes(plano)) return reply(400);
    await pool.query('INSERT INTO perfis (email,cnpj,uf,regime,segmento,plano) VALUES ($1,$2,$3,$4,$5,$6)',
      [email,cnpj,uf,regime,segmento.trim(),plano]);
    reply(201,true);
  } catch (error) { reply(error instanceof SyntaxError ? 400 : 503); }
}).listen(Number(process.env.PORT || 10000), '0.0.0.0');
