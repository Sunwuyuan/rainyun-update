import pg from 'pg';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';

export const schema=`
  CREATE TABLE IF NOT EXISTS users(id text PRIMARY KEY, name text NOT NULL, avatar text, username text);
  CREATE TABLE IF NOT EXISTS sessions(token text PRIMARY KEY, uid text REFERENCES users(id), expires bigint NOT NULL);
  CREATE TABLE IF NOT EXISTS flows(state text PRIMARY KEY, verifier text NOT NULL, expires bigint NOT NULL);
  CREATE TABLE IF NOT EXISTS keys(id serial PRIMARY KEY, uid text NOT NULL REFERENCES users(id), label text NOT NULL, secret text NOT NULL, kind text NOT NULL);
  CREATE TABLE IF NOT EXISTS rules(k integer REFERENCES keys(id) ON DELETE CASCADE, app integer, project integer NOT NULL, template integer NOT NULL, mode text NOT NULL, time text NOT NULL, zone text NOT NULL, due bigint NOT NULL, "lastRelease" integer DEFAULT 0, status text DEFAULT '', PRIMARY KEY(k,app));
  CREATE TABLE IF NOT EXISTS webhooks(k integer REFERENCES keys(id) ON DELETE CASCADE, app integer NOT NULL, project integer NOT NULL, template integer NOT NULL, digest text UNIQUE NOT NULL, "nextCheck" bigint NOT NULL DEFAULT 0, "encryptedToken" text, PRIMARY KEY(k,app));
  CREATE TABLE IF NOT EXISTS update_history(id bigserial PRIMARY KEY, uid text NOT NULL REFERENCES users(id), app integer NOT NULL, source text NOT NULL, message text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
  CREATE INDEX IF NOT EXISTS update_history_user_id ON update_history(uid,id DESC);`;

export async function openStore(){
  let pool;
  if(process.env.NODE_ENV==='test' && !process.env.DATABASE_URL){
    const {PGlite}=await import('@electric-sql/pglite');
    pool=new PGlite(); await pool.exec(schema);
  } else {
    if(!process.env.DATABASE_URL) throw Error('需要配置 PostgreSQL DATABASE_URL');
    pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
    await pool.query(schema);
  }
  return {
    async one(sql,...args){return (await pool.query(sql,args)).rows[0];},
    async all(sql,...args){return (await pool.query(sql,args)).rows;},
    async run(sql,...args){const r=await pool.query(sql,args);return r.rowCount??r.affectedRows;},
    async log(uid,app,source,message){await pool.query('INSERT INTO update_history(uid,app,source,message) VALUES($1,$2,$3,$4)',[uid,app,source,message]);}
  };
}
export const hash = value => createHash('sha256').update(value).digest('hex');
export function seal(value,key,context) {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(context));
  const bytes=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
  return [iv,cipher.getAuthTag(),bytes].map(b=>b.toString('base64')).join('.');
}
export function unseal(value,key,context) {
  const [iv,tag,bytes]=value.split('.').map(x=>Buffer.from(x,'base64'));
  const cipher=createDecipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(context)); cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(bytes),cipher.final()]).toString('utf8');
}
