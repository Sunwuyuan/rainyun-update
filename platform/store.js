import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export function openStore(dir) {
  mkdirSync(dir, {recursive:true, mode:0o700});
  const db = new DatabaseSync(path.join(dir, 'platform.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS flows(state TEXT PRIMARY KEY, verifier TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS keys(id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL REFERENCES users(id), label TEXT NOT NULL, secret TEXT NOT NULL, kind TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS rules(k INTEGER REFERENCES keys(id) ON DELETE CASCADE, app INTEGER, project INTEGER NOT NULL, template INTEGER NOT NULL, mode TEXT NOT NULL, time TEXT NOT NULL, zone TEXT NOT NULL, due INTEGER NOT NULL, lastRelease INTEGER DEFAULT 0, status TEXT DEFAULT '', PRIMARY KEY(k,app));`);
  if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'avatar')) {
    db.exec('ALTER TABLE users ADD COLUMN avatar TEXT');
  }
  if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'username')) {
    db.exec('ALTER TABLE users ADD COLUMN username TEXT');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS webhooks(
    k INTEGER REFERENCES keys(id) ON DELETE CASCADE, app INTEGER NOT NULL, project INTEGER NOT NULL,
    template INTEGER NOT NULL, digest TEXT UNIQUE NOT NULL, nextCheck INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(k,app));`);
  if (!db.prepare('PRAGMA table_info(webhooks)').all().some(column => column.name === 'encryptedToken')) {
    db.exec('ALTER TABLE webhooks ADD COLUMN encryptedToken TEXT');
  }
  return db;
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
