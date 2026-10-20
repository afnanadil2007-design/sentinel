import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:tls';
import {readFileSync} from 'node:fs';
import {inspectTls} from '../src/network.js';
const fixture=(name:string)=>readFileSync(new URL(`../../test/fixtures/tls/${name}`,import.meta.url));
for(const [certificate,expected] of [['valid.crt',true],['expired.crt',false],['selfsigned.crt',false]] as const){
  test(`TLS inspection records expiry and trust for ${certificate} without external DNS`,async t=>{
    const server=createServer({key:fixture('leaf.key'),cert:fixture(certificate)},socket=>socket.end());
    server.on('tlsClientError',()=>{});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
    const host=certificate==='selfsigned.crt'?'self.certsentry.test':certificate==='expired.crt'?'expired.certsentry.test':'valid.certsentry.test';
    const port=(server.address() as {port:number}).port;
    const result=await inspectTls(new URL(`https://${host}:${port}`),['127.0.0.1'],1000,fixture('ca.crt'));
    assert.equal(result.trusted,expected);assert.ok(Number.isFinite(result.days));
    if(certificate==='expired.crt')assert.ok(result.days<0);
  });
}
test('TLS identity mismatch is never reported trusted',async t=>{
  const server=createServer({key:fixture('leaf.key'),cert:fixture('valid.crt')},socket=>socket.end());
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
  const result=await inspectTls(new URL(`https://wrong.certsentry.test:${(server.address() as {port:number}).port}`),['127.0.0.1'],1000,fixture('ca.crt'));assert.equal(result.trusted,false);
});
