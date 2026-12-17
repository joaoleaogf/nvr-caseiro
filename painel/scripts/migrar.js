// Aplica api/_lib/schema.sql no banco de DATABASE_URL.
//   set -a; . ./.env.local; set +a; node scripts/migrar.js
import { readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';

const sql = neon(process.env.DATABASE_URL);
const texto = readFileSync(new URL('../api/_lib/schema.sql', import.meta.url), 'utf8');
// o driver HTTP roda uma instrucao por chamada: quebra no ";" do fim de linha
const instrucoes = texto.replace(/--.*$/gm, '').split(/;\s*$/m).map(s => s.trim()).filter(Boolean);
for (const i of instrucoes) await sql.query(i);
const tabelas = await sql`select table_name from information_schema.tables
  where table_schema = 'public' order by table_name`;
console.log(`${instrucoes.length} instrucoes aplicadas · tabelas: ${tabelas.map(t => t.table_name).join(', ')}`);
