import test from 'node:test';
import assert from 'node:assert/strict';
import { assertLive, Budget } from '../src/core.mjs';
import { DiscordReader } from '../src/discord.mjs';
import { normalize } from '../src/records.mjs';
import { collect } from '../src/collect.mjs';
import { Store } from '../src/store.mjs';
import { config, temp, msg, FixtureAPI, START } from './fixtures.mjs';

const collectionConfig = () => ({ applicationId:'1566997217254973550', guildId:'1285156773011001395', ticketRules:{reviewed:true}, deployment:{enabled:true,persistentLocalDiskVerified:true,encryptionAtRestVerified:true,accessApproved:true,privacyRequirements:'not-required'} });
test('Trueo collection-only profile needs no fabricated privacy fields, but keeps runtime/access/ticket gates',()=>{
 const c=collectionConfig(); assert.doesNotThrow(()=>assertLive(c,{content:true}));
 for(const key of ['enabled','persistentLocalDiskVerified','encryptionAtRestVerified','accessApproved'])assert.throws(()=>assertLive({...c,deployment:{...c.deployment,[key]:false}}),{code:'LIVE_NOT_APPROVED'});
 assert.throws(()=>assertLive({...c,ticketRules:{reviewed:false}},{content:true}),{code:'TICKET_RULES_UNVERIFIED'});
});
test('Pixie/default privacy checks remain enforced and Trueo exception cannot select another bot/server',()=>{
 const c=collectionConfig(); delete c.deployment.privacyRequirements;
 assert.throws(()=>assertLive(c),{code:'LIVE_NOT_APPROVED'});
 const other=collectionConfig(); other.guildId='1483585682621337825';
 assert.throws(()=>assertLive(other));
 const otherApp=collectionConfig();otherApp.applicationId='1561958581408899144';assert.throws(()=>assertLive(otherApp));
});
test('raw payload preserves unknown fields and exact content without duplicating a second payload',()=>{
 const m={...msg(1),content:'  \n=unchanged🧡\t',extra_api_field:{a:[1,2]},author:{...msg(1).author,avatar:'opaque'}};
 const r=normalize(m,{id:'100'},'200',undefined,{preserveRaw:true});
 assert.deepEqual(r.message,m);assert.equal(r.rawMessagePreserved,true);assert.equal(r.raw,undefined);
 const legacy=normalize(m,{id:'100'},'200');assert.equal(legacy.message.extra_api_field,undefined);assert.equal(legacy.rawMessagePreserved,undefined);
});
test('raw quoted body from another channel is explicitly omitted, not silently labelled complete',()=>{
 const m={...msg(1),referenced_message:{id:'5',channel_id:'999',content:'other channel'},message_reference:{channel_id:'999',message_id:'5'}};
 const r=normalize(m,{id:'100'},'200',undefined,{preserveRaw:true});
 assert.equal(r.message.referenced_message,undefined);assert.equal(r.omittedReferenceBody,true);assert.deepEqual(r.message.message_reference,m.message_reference);
});
test('collection commits raw messages once and resumes without data duplication',async t=>{
 const c=config(temp(t));c.preserveRawMessages=true;
 const m={...msg(1),unknown_field:{preserved:true}};const api=new FixtureAPI([m]);const store=new Store(c.dataDir,{minFreeBytes:1});t.after(()=>store.close());
 const first=await collect(api,store,c,{start:START,end:START+5000});assert.equal(first.status,'complete');
 const second=await collect(api,store,c,{}, {runId:first.runId});assert.equal(second.status,'complete');assert.equal(store.counts().messages,1);
 assert.deepEqual([...store.records({guild:c.guildId,start:START,end:START+5000})][0].message,m);
});
test('real GET transport paces each fetch while preserving fixed origin and redirects policy',async t=>{
 let now=10000; const times=[];const waits=[];const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 globalThis.fetch=async(url,init)=>{assert.equal(new URL(url).origin,'https://discord.com');assert.equal(init.method,'GET');assert.equal(init.redirect,'error');times.push(now);return new Response(JSON.stringify({id:'300',bot:true}),{headers:{'content-type':'application/json'}});};
 const budget=new Budget({maxRequests:10,maxSeconds:30,minRequestIntervalMs:100},{now:()=>now});budget.wait=async ms=>{waits.push(ms);now+=ms;};
 const api=new DiscordReader({token:'SYNTHETIC_TEST_ONLY',guildId:'200',budget});await api.identity();await api.guild();await api.roles();
 assert.deepEqual(times,[10000,10100,10200]);assert.deepEqual(waits,[100,100]);
});
