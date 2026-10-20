import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { fork } from 'node:child_process';
import { Policy } from '../src/policy.js';
import { Store } from '../src/store.js';
import { fixture, operator, viewer } from './helpers.js';
import { canonical, validateAction } from '../src/schema.js';

test('approval binds the exact action and arguments and executes once', t => {
  const f = fixture(); t.after(f.cleanup); const policy = new Policy(f.store);
  const { token } = policy.approve(f.proposal.id, operator);
  assert.throws(() => policy.execute(f.proposal.id, f.proposal.action, { ...f.proposal.args, note: 'Different' }, token, operator), /differ/);
  assert.equal(f.store.incident(f.incident.id)?.state, 'open');
  policy.execute(f.proposal.id, f.proposal.action, f.proposal.args, token, operator);
  assert.equal(f.store.incident(f.incident.id)?.state, 'acknowledged');
  assert.throws(() => policy.execute(f.proposal.id, f.proposal.action, f.proposal.args, token, operator), /already executed/);
  assert.equal(f.store.audits(f.incident.id).filter(e => e.kind === 'action.executed').length, 1);
});
test('kill switch outranks a valid token without consuming it', t => {
  const f = fixture(); t.after(f.cleanup); const policy = new Policy(f.store), { token } = policy.approve(f.proposal.id, operator);
  policy.setKillSwitch(true, operator);
  assert.throws(() => policy.execute(f.proposal.id, f.proposal.action, f.proposal.args, token, operator), /stopped/);
  policy.setKillSwitch(false, operator);
  assert.equal(policy.execute(f.proposal.id, f.proposal.action, f.proposal.args, token, operator).state, 'executed');
});
test('read-only principal cannot approve, execute, reject or release the kill switch', t => {
  const f = fixture(); t.after(f.cleanup); const p = new Policy(f.store);
  assert.throws(()=>p.approve(f.proposal.id,viewer),/Read-only/);
  assert.throws(()=>p.execute(f.proposal.id,f.proposal.action,f.proposal.args,'',viewer),/Read-only/);
  assert.throws(()=>p.reject(f.proposal.id,viewer),/Read-only/);
  assert.throws(()=>p.setKillSwitch(false,viewer),/Read-only/);
});
test('expiry, tampered signatures and different sessions are refused', t => {
  const now = Date.now(); let clock = now; const f = fixture(now); t.after(f.cleanup);
  const p = new Policy(f.store,()=>clock), { token } = p.approve(f.proposal.id,operator,1000);
  assert.throws(()=>p.execute(f.proposal.id,f.proposal.action,f.proposal.args,token.slice(0,-1)+'z',operator),/signature/);
  const unicodeToken=token.split('.').slice(0,3).join('.')+'.'+'Ω'.repeat(64);
  assert.throws(()=>p.execute(f.proposal.id,f.proposal.action,f.proposal.args,unicodeToken,operator),/signature/);
  assert.throws(()=>p.execute(f.proposal.id,f.proposal.action,f.proposal.args,token,{id:'other',role:'operator'}),/another session/);
  clock += 1001;
  assert.throws(()=>p.execute(f.proposal.id,f.proposal.action,f.proposal.args,token,operator),/expired/);
  assert.equal(f.store.incident(f.incident.id)?.state,'open');
});
test('resolved incidents, stale proposals and rejected responses cannot execute', t => {
  const f=fixture(); t.after(f.cleanup);const p=new Policy(f.store);
  f.incident.state='resolved'; f.store.putIncident(f.incident);
  assert.throws(()=>p.approve(f.proposal.id,operator),/resolved/);
  f.incident.state='open';f.store.putIncident(f.incident);f.proposal.createdAt-=31*60_000;f.store.putProposal(f.proposal);
  assert.throws(()=>p.approve(f.proposal.id,operator),/stale/);
  p.reject(f.proposal.id,operator);
  assert.throws(()=>p.approve(f.proposal.id,operator),/no longer/);
});
test('registry rejects unknown action, extra keys, prototype keys and unbounded pause',()=>{
  assert.throws(()=>validateAction('shell',{command:'ls'}),/outside/);
  assert.throws(()=>validateAction('monitor.pause',{monitorId:'m',minutes:1440}),/5 or 15/);
  assert.throws(()=>validateAction('incident.acknowledge',{incidentId:'i',note:'n',extra:true}),/exactly/);
  assert.throws(()=>validateAction('monitor.pause',JSON.parse('{"__proto__":{},"monitorId":"m","minutes":5}')),/Forbidden/);
  assert.equal(canonical({b:2,a:1}),canonical({a:1,b:2}));
});
test('four competing processes consume an approval exactly once',async t=>{
  const f=fixture();t.after(f.cleanup);const p=new Policy(f.store),{token}=p.approve(f.proposal.id,operator);
  const workers=Array.from({length:4},()=>fork(new URL('./race-worker.js',import.meta.url),[],{stdio:['ignore','ignore','ignore','ipc']}));
  const results=await Promise.all(workers.map(worker=>new Promise<boolean>((resolve,reject)=>{
    const timer=setTimeout(()=>{worker.kill();reject(new Error('Race worker timeout'));},15000);
    worker.on('error',reject);
    worker.on('message',message=>{
      if(message==='ready')worker.send({path:f.path,proposal:f.proposal,token,principal:operator});
      else {clearTimeout(timer);resolve((message as {ok:boolean}).ok);}
    });
  })));
  assert.equal(results.filter(Boolean).length,1);
  assert.equal(f.store.audits(f.incident.id).filter(e=>e.kind==='action.executed').length,1);
});
test('token and approval binding survive an application restart', t=>{
  const f=fixture();const {token}=new Policy(f.store).approve(f.proposal.id,operator);f.store.close();
  const reopened=new Store(f.path);t.after(()=>{reopened.close();rmSync(f.dir,{recursive:true,force:true});});
  assert.equal(new Policy(reopened).execute(f.proposal.id,f.proposal.action,f.proposal.args,token,operator).state,'executed');
});
test('audit rows cannot be overwritten or deleted',t=>{
  const f=fixture();t.after(f.cleanup);
  assert.throws(()=>f.store.db.exec('DELETE FROM audit'),/append-only/);
  assert.throws(()=>f.store.db.exec("UPDATE audit SET actor='changed'"),/append-only/);
});

test('failed dispatch rolls back token consumption and preserves an auditable denial',t=>{
  const f=fixture();t.after(f.cleanup);const p=new Policy(f.store),{token}=p.approve(f.proposal.id,operator);
  f.store.db.exec("CREATE TRIGGER reject_state BEFORE UPDATE ON incidents BEGIN SELECT RAISE(ABORT,'injected failure'); END");
  assert.throws(()=>p.execute(f.proposal.id,f.proposal.action,f.proposal.args,token,operator),/injected failure/);
  assert.equal(f.store.incident(f.incident.id)?.state,'open');
  assert.equal((f.store.db.prepare('SELECT used_at FROM approvals WHERE proposal_id=?').get(f.proposal.id) as {used_at:null}).used_at,null);
  assert.ok(f.store.audits(f.incident.id).some(e=>e.kind==='execution.denied'));
  f.store.db.exec('DROP TRIGGER reject_state');assert.equal(p.execute(f.proposal.id,f.proposal.action,f.proposal.args,token,operator).state,'executed');
});
