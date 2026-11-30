import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {seal,unseal} from '../store.js';
import {nextDaily,targetVersion} from '../updates.js';

test('凭据只能在所属账户解密',()=>{
  const key=randomBytes(32),token=seal('test-key',key,'alice');
  assert.equal(unseal(token,key,'alice'),'test-key');assert.throws(()=>unseal(token,key,'bob'));
});
test('每天按用户的当地时间调度',()=>{
  const now=Date.parse('2026-11-30T20:00:00Z');
  assert.equal(new Date(nextDaily('03:00','Asia/Shanghai',now)).toISOString(),'2026-12-01T19:00:00.000Z');
  assert.throws(()=>nextDaily('25:01','Asia/Shanghai',now));
});
test('兼容非数字版本且忽略私有版本',()=>{
  const versions=[{version:'winter',id:8,is_public:true},{version:'spring',id:19,is_public:true},{version:'draft',id:21,is_public:false}];
  assert.equal(targetVersion(versions,'winter').version,'spring');assert.equal(targetVersion(versions,'missing'),null);
});
