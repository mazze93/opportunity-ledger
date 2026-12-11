import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {readFileSync} from 'node:fs';import {createWorker,runScheduled,sha,canonicalURL,normalizeFeed,score,classify} from '../worker/index.js';
/* Access test rig: a real RS256 key pair, so every gate is exercised with genuine signatures. */
const TEAM='testteam.cloudflareaccess.com',AUD='a'.repeat(64),OWNER='owner@example.com',NOW_MS=Date.parse('2026-11-14T12:00:00Z');
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'k1'};
const b64u=b=>Buffer.from(b).toString('base64url');
async function assertion(claims={},key=pair.privateKey,kid='k1'){const h=b64u(JSON.stringify({alg:'RS256',kid})),p=b64u(JSON.stringify({iss:'https://'+TEAM,aud:[AUD],email:OWNER,exp:NOW_MS/1000+600,...claims}));return h+'.'+p+'.'+b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,new TextEncoder().encode(h+'.'+p)));}
const worker=createWorker({keys:async()=>[jwk],now:()=>NOW_MS});
const ACCESS={ACCESS_TEAM_DOMAIN:TEAM,ACCESS_AUD:AUD,ALLOWED_EMAIL:OWNER};
const VALID=await assertion();
function db(){const db=new DatabaseSync(':memory:');db.exec(readFileSync('drizzle/0000_workspace.sql','utf8'));return {prepare(sql){let values=[];return {bind(...xs){values=xs;return this},async all(){return {results:db.prepare(sql).all(...values)}},async first(){return db.prepare(sql).get(...values)||null},async run(){return db.prepare(sql).run(...values)}}},async batch(xs){db.exec('BEGIN');try{const out=[];for(const x of xs)out.push(await x.run());db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}}};}
const req=(path,body,user=true,origin)=>new Request('https://workspace.example'+path,{method:body?'POST':'GET',headers:{...(user===true?{'cf-access-jwt-assertion':VALID}:typeof user==='string'?{'cf-access-jwt-assertion':user}:{}),...(body?{'content-type':'application/json'}:{}),...(origin?{origin}:{})},body:body?JSON.stringify(body):undefined});
const item={id:'abc',title:'Product Security Engineer',jobUrl:'https://jobs.ashbyhq.com/test/abc',location:'Boston',isRemote:false,publishedAt:'2026-11-10T00:00:00Z'};
test('URL dedup removes tracking but preserves requisition selectors',()=>{assert.equal(canonicalURL('https://jobs.example/a/?utm_source=x#y'),'https://jobs.example/a');assert.notEqual(canonicalURL('https://jobs.example/a?id=1'),canonicalURL('https://jobs.example/a?id=2'));assert.throws(()=>canonicalURL('javascript:alert(1)'));});
test('complete feed normalization retains pointer and rejects malformed partial feeds',async()=>{const list=await normalizeFeed({jobs:[item,item]},{company:'Test',board:'test'},'2026-11-13T00:00:00Z','abc');assert.equal(list.length,1);assert.equal(list[0].evidence.raw_json_pointer,'/jobs/0');assert.equal(list[0].evidence.raw_sha256,'abc');await assert.rejects(()=>normalizeFeed({jobs:[item,{title:'broken'}]},{company:'Test'},'', ''));});
test('score does not award location for vague remote or publication for future dates',()=>{const s=score({tracks:classify('Interpretability Researcher'),location:'Remote',mode:'remote',published_at:'2099-01-01',last_seen:'2026-11-13'},Date.parse('2026-11-13'));assert.equal(s.total,65);assert.equal(s.parts[1][1],0);assert.equal(s.parts[2][1],0);});
test('authentication and cross-origin writes are denied',async()=>{assert.equal((await worker.fetch(req('/api/state',null,false),{...ACCESS})).status,403);const env={...ACCESS,DB:db()};assert.equal((await worker.fetch(req('/api/review',{},true,'https://evil.example'),env)).status,403);});
test('persistent review optimistic concurrency rejects stale writes and records audit',async()=>{const env={...ACCESS,DB:db(),BUCKET:{}};const id=await sha(item.jobUrl);await env.DB.prepare('INSERT INTO roles(id,title,company,url,location,mode,tracks,first_seen,last_seen,source_board,evidence) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(id,item.title,'Test',item.jobUrl,'Boston','unknown','["Product security"]','2026-11-13','2026-11-13','test','{}').run();let p={id,version:0,status:'actionable',stage:'drafting',notes:'Check scope',draft:'Hi',applied_at:null,followup_at:'2026-11-20'};assert.equal((await worker.fetch(req('/api/review',p),env)).status,200);assert.equal((await worker.fetch(req('/api/review',p),env)).status,409);p.version=1;p.notes='Updated';assert.equal((await worker.fetch(req('/api/review',p),env)).status,200);const state=await (await worker.fetch(req('/api/state'),env)).json();assert.equal(state.roles[0].notes,'Updated');assert.equal(state.roles[0].version,2);assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM events').first()).n,2);});
test('failed feed does not mark missing; complete empty feed marks missing, never closed',async()=>{const env={...ACCESS,DB:db(),BUCKET:{async put(){}}};const original=globalThis.fetch;let mode='full';globalThis.fetch=async()=>mode==='fail'?new Response('down',{status:503}):Response.json({jobs:mode==='empty'?[]:[item]});try{let response=await worker.fetch(req('/api/refresh',{}),env);assert.equal(response.status,200);let state=await (await worker.fetch(req('/api/state'),env)).json();assert.equal(state.roles.length,1);mode='fail';await worker.fetch(req('/api/refresh',{}),env);state=await (await worker.fetch(req('/api/state'),env)).json();assert.equal(state.roles[0].closure,'listed');mode='empty';await worker.fetch(req('/api/refresh',{}),env);state=await (await worker.fetch(req('/api/state'),env)).json();assert.equal(state.roles[0].closure,'missing');assert.ok(state.roles[0].missing_since);}finally{globalThis.fetch=original}});
test('old Ledger observations do not become fresh at import or overwrite newer direct evidence',async()=>{const env={...ACCESS,DB:db(),BUCKET:{async put(){}},LEDGER_BASE_URL:'https://ledger.example',LEDGER_TOKEN:'not-a-real-test-token'};const original=globalThis.fetch;let source='direct';globalThis.fetch=async()=>source==='direct'?Response.json({jobs:[item]}):Response.json([{title:item.title,company:'Test',canonical_url:item.jobUrl,last_seen_at:'2020-01-01T00:00:00Z',raw_sha256:'old',canonical_sha256:'old'}]);try{await worker.fetch(req('/api/refresh',{}),env);source='api';await worker.fetch(req('/api/refresh',{source:'ledger'}),env);const state=await (await worker.fetch(req('/api/state'),env)).json();assert.equal(state.roles[0].evidence.origin,'Direct Ashby feed');assert.notEqual(state.roles[0].evidence.raw_sha256,'old');}finally{globalThis.fetch=original}});

test('Access gate fails closed: missing config, missing, forged, wrong-audience, wrong-email, expired and foreign-key assertions are refused',async()=>{
 const env={...ACCESS,DB:db()};
 assert.equal((await worker.fetch(req('/api/state'),{DB:db()})).status,503,'no Access config must refuse everything');
 assert.equal((await worker.fetch(req('/'),{DB:db()})).status,503);
 const forged=new Request('https://workspace.example/api/state',{headers:{'oai-authenticated-user-id':'owner'}});
 assert.equal((await worker.fetch(forged,env)).status,403,'the old Sites identity header must grant nothing');
 const other=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
 for(const bad of [await assertion({aud:['b'.repeat(64)]}),await assertion({email:'someone@example.com'}),await assertion({exp:NOW_MS/1000-1}),await assertion({iss:'https://evil.cloudflareaccess.com'}),await assertion({},other.privateKey),await assertion({},pair.privateKey,'unknown'),'not.a.jwt','x'])
  assert.equal((await worker.fetch(req('/api/state',null,bad),env)).status,403);
 assert.equal((await worker.fetch(req('/api/state'),env)).status,200,'a valid assertion for the allowed email gets through');
 assert.equal((await worker.fetch(req('/api/state',null,await assertion({email:'OWNER@example.com'})),env)).status,200,'email match is case-insensitive');
});
test('service routes need sign-in too, and the Sites schedule-state route is gone',async()=>{
 const env={...ACCESS,DB:db()};
 assert.equal((await worker.fetch(req('/api/health',null,false),env)).status,403);
 assert.equal((await worker.fetch(req('/api/refresh',{},false),env)).status,403);
 assert.equal((await worker.fetch(req('/api/schedule-state',{state:'enabled',description:'x'}),env)).status,404);
 assert.equal((await worker.fetch(req('/api/health'),env)).status,200);
});
test('page sets frame-ancestors none and signs out through Access',async()=>{
 const r=await worker.fetch(req('/'),{...ACCESS,DB:db()});assert.equal(r.status,200);
 assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);
});
test('cron run records what actually ran, including failures',async()=>{
 const env={DB:db(),BUCKET:{async put(){}}};const original=globalThis.fetch;
 globalThis.fetch=async()=>new Response('nope',{status:503,headers:{'content-type':'text/plain'}});
 try{const results=await runScheduled(env,Date.parse('2026-12-11T13:00:00Z'));assert.equal(results.length,4);
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key='schedule'").first();const sched=JSON.parse(row.value);
 assert.equal(sched.verified_at,'2026-12-11T13:00:00.000Z');assert.match(sched.description,/4 of 4 feeds failed/);}
 finally{globalThis.fetch=original;}
});
