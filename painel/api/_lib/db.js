// Postgres (Neon) por HTTP: cada consulta e uma requisicao, sem pool para
// segurar -- o jeito certo numa funcao que pode dormir entre uma chamada e outra.
import { neon } from '@neondatabase/serverless';

let sql = null;
export function db() {
  if (!sql) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL nao configurada');
    sql = neon(process.env.DATABASE_URL);
  }
  return sql;
}
