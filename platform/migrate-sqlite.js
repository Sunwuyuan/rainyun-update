import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import pg from 'pg';
import {schema} from './store.js';

// Stop the SQLite writer before running. An occupied target is never overwritten.
const source=new DatabaseSync(process.argv[2],{readOnly:true});
const target=new pg.Client({connectionString:process.env.DATABASE_URL});
await target.connect();
try {
  source.exec('BEGIN');
  await target.query('BEGIN');
  await target.query(schema);
  for(const table of ['users','sessions','flows','keys','rules','webhooks']) {
    assert.equal((await target.query(`SELECT count(*) FROM ${table}`)).rows[0].count,'0');
    const rows=source.prepare(`SELECT * FROM ${table}`).all();
    for(const row of rows){
      const cols=Object.keys(row);
      const inserted=await target.query(`INSERT INTO ${table} (${cols.map(c=>'"'+c+'"')}) VALUES (${cols.map((_,i)=>'$'+(i+1))}) RETURNING *`,Object.values(row));
      for(const col of cols) assert.ok(row[col]===null?inserted.rows[0][col]===null:String(row[col])===String(inserted.rows[0][col]),`${table}.${col} mismatch`);
    }
    console.log(`${table}: ${rows.length}`);
  }
  const last=source.prepare("SELECT seq FROM sqlite_sequence WHERE name='keys'").get()?.seq||0;
  await target.query("SELECT setval('keys_id_seq',$1,$2)",[Math.max(last,1),last>0]);
  await target.query(`INSERT INTO update_history(uid,app,source,message) SELECT keys.uid,rules.app,'migration',rules.status FROM rules JOIN keys ON keys.id=rules.k WHERE rules.status<>''`);
  await target.query('COMMIT');
} catch(e){await target.query('ROLLBACK');throw e;}
finally{source.close();await target.end();}
