// SISCAT - servidor com persistência em banco de dados (SQLite)
// Serve o site estático e expõe uma API simples para salvar/carregar os dados
// (materiais em estoque, movimentações e histórico de cautela/descautela).

const express = require('express');
const path = require('path');
const Database = require('better-sqlite3');

const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'siscat.db');

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Banco de dados ----------
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

// Tabela única guardando o "estado" completo do SISCAT (materiais, movimentações,
// cautelas e contadores) como um snapshot JSON. Simples e robusto: o front-end
// já trabalha com esse objeto único (DATA) e apenas salva/recupera esse snapshot
// a cada ação (novo material, entrada/saída, cautela, descautela).
db.exec(`
  CREATE TABLE IF NOT EXISTS estado (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    dados TEXT NOT NULL,
    atualizado_em TEXT NOT NULL
  );
`);

// Também mantemos um histórico append-only de cada evento de cautela/descautela
// e de cada movimentação, para consulta/relatório e para não depender só do
// snapshot (auditoria).
db.exec(`
  CREATE TABLE IF NOT EXISTS eventos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tipo TEXT NOT NULL,           -- 'entrada' | 'saida' | 'cautela' | 'descautela' | 'material_criado' | 'material_removido'
    payload TEXT NOT NULL,        -- JSON com os detalhes do evento
    criado_em TEXT NOT NULL
  );
`);

const getEstadoStmt = db.prepare('SELECT dados FROM estado WHERE id = 1');
const upsertEstadoStmt = db.prepare(`
  INSERT INTO estado (id, dados, atualizado_em) VALUES (1, ?, ?)
  ON CONFLICT(id) DO UPDATE SET dados = excluded.dados, atualizado_em = excluded.atualizado_em
`);
const insertEventoStmt = db.prepare(`
  INSERT INTO eventos (tipo, payload, criado_em) VALUES (?, ?, ?)
`);

// ---------- API ----------

// Retorna o estado completo salvo (ou null se ainda não existe nada salvo)
app.get('/api/estado', (req, res) => {
  const row = getEstadoStmt.get();
  if (!row) return res.json({ dados: null });
  res.json({ dados: JSON.parse(row.dados) });
});

// Salva o estado completo (materiais, movimentações, cautelas, contadores).
// Também grava um evento de auditoria simples com o que mudou, se informado.
app.post('/api/estado', (req, res) => {
  const dados = req.body && req.body.dados;
  if (!dados || typeof dados !== 'object') {
    return res.status(400).json({ erro: 'Corpo inválido: esperado { dados: {...} }' });
  }
  const agora = new Date().toISOString();
  upsertEstadoStmt.run(JSON.stringify(dados), agora);

  const evento = req.body.evento; // opcional: { tipo, payload }
  if (evento && evento.tipo) {
    insertEventoStmt.run(evento.tipo, JSON.stringify(evento.payload || {}), agora);
  }

  res.json({ ok: true, atualizado_em: agora });
});

// Histórico de eventos (auditoria) — útil para relatórios de cautela/descautela
// separados do snapshot atual.
app.get('/api/eventos', (req, res) => {
  const tipo = req.query.tipo;
  const rows = tipo
    ? db.prepare('SELECT * FROM eventos WHERE tipo = ? ORDER BY id DESC LIMIT 500').all(tipo)
    : db.prepare('SELECT * FROM eventos ORDER BY id DESC LIMIT 500').all();
  res.json(rows.map(r => ({ ...r, payload: JSON.parse(r.payload) })));
});

app.listen(PORT, () => {
  console.log(`SISCAT rodando em http://localhost:${PORT}`);
  console.log(`Banco de dados: ${DB_PATH}`);
});
