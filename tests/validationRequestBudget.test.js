import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createBudgetedFetch} from '../scripts/validation-request-budget.mjs';
import {callOpenAICompatible} from '../server/provider/openaiCompatible.js';
async function directory(t){const dir=await mkdtemp(join(tmpdir(),'request-budget-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
test('parallel validation transports share exclusive slots and failed HTTP attempts spend budget',async t=>{
 const dir=await directory(t);let sent=0;
 const config={slotDirectory:dir,startAfter:162,limit:164,allowedOrigin:'https://example.invalid',fetchImpl:async()=>{sent++;throw new Error('network failed');}};
 const a=createBudgetedFetch(config),b=createBudgetedFetch(config);
 const results=await Promise.allSettled([a('https://example.invalid/v1'),b('https://example.invalid/v1'),a('https://example.invalid/v1')]);
 assert.equal(sent,2);assert.equal(results.filter(x=>x.reason.message==='VALIDATION_HTTP_BUDGET_EXHAUSTED').length,1);
 assert.deepEqual((await readdir(dir)).sort(),['163.json','164.json']);
});
test('an unapproved endpoint never consumes a slot or contacts the network',async t=>{
 const dir=await directory(t);const budget=createBudgetedFetch({slotDirectory:dir,limit:2,allowedOrigin:'https://example.invalid',fetchImpl:()=>assert.fail('network')});
 await assert.rejects(budget('https://different.invalid/v1'),/ENDPOINT_NOT_ALLOWED/);assert.deepEqual(await readdir(dir),[]);
});
test('the actual provider recovery is charged as a second HTTP request, not hidden in complete',async t=>{
 const dir=await directory(t);let sent=0;
 const fetchImpl=createBudgetedFetch({slotDirectory:dir,limit:2,allowedOrigin:'https://api.deepseek.com',fetchImpl:async()=>{
  sent++;return new Response(JSON.stringify({choices:[{message:sent===1?{content:'',reasoning_content:'only reasoning'}:{content:'ok'},finish_reason:sent===1?'length':'stop'}]}),{status:200});
 }});
 const result=await callOpenAICompatible({provider:{baseUrl:'https://api.deepseek.com',apiKey:'test',model:'deepseek-flash',reasoningMode:'auto'},messages:[{role:'user',content:'test'}],fetchImpl});
 assert.equal(result.content,'ok');assert.equal(result.reasoningRecovery.used,true);assert.equal(sent,2);assert.equal((await readdir(dir)).length,2);
 await assert.rejects(fetchImpl('https://api.deepseek.com/chat/completions'),/BUDGET_EXHAUSTED/);
});
