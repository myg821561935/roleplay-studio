import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanJourneyOpening } from '../public/modules/journeyText.js';
import { prepareJourney, resolveJourneyChoice, inspectJourney, actorFacts, storyOnly } from '../server/agent/journeyGuard.js';
import { deriveConservativeNarrativeTurnFrame } from '../server/agent/turnFrame.js';
import { AgentService } from '../server/services/agentService.js';

const start = '[ 开局设定：试卷 ]\n';
const entries = [{ title:'详细人物:小青', content:'- 外观：青衣少年，手持折扇。' }];
const actors = actorFacts(entries);

test('开局清除截断的网页及规则占位，不影响真实身份和后续开场指令', () => {
  const source = start+'**当前身份**：系统指令：测试\n**姓名 / 称谓**：林雨\n[ 指定开局切入点 ]\n<html><head>css\n\n（系统指令：请开始）';
  const result = cleanJourneyOpening(source);
  assert.doesNotMatch(result,/html|css|当前身份/);
  assert.match(result,/林雨/);
  assert.match(result,/请开始/);
  assert.equal(cleanJourneyOpening('你好<html>'),'你好<html>');
});

test('中文、数字、加粗选项按原编号解析，不执行未选择的建议', () => {
  for(const line of ['- **选项二：【沿河】**','>选项二： 【沿河】','- 选项2：【沿河】']) {
    const previous = '夜雨落在码头。\n'+line;
    assert.equal(resolveJourneyChoice('选项2',previous),'【沿河】');
    assert.equal(resolveJourneyChoice('选项4',previous),'');
    const list = [{role:'user',content:'选项2'}];
    prepareJourney(list,[{role:'user',content:start},{role:'assistant',content:previous}],'选项2',entries);
    assert.match(list.at(-1).content,/【沿河】/);
  }
});

test('人物证据和重复检测不将选项和幕后评论当成事实', () => {
  assert.equal(inspectJourney('少女正是小青。',{actors}).issues.length,1);
  assert.equal(inspectJourney('少年正是小青。',{actors}).issues.length,0);
  assert.equal(inspectJourney('江水'.repeat(50),{actors,previous:'江水'.repeat(50)}).issues.length,1);
  const raw = '【未时｜渡口】\n\n雨落。\n<yue_tucao>评论</yue_tucao>\n>选项一：上船\n>选项二：离开';
  const {content}=inspectJourney(raw,{actors});
  assert.doesNotMatch(content,/评论/);
  assert.doesNotMatch(storyOnly(content),/上船/);
  const frame = deriveConservativeNarrativeTurnFrame({content});
  assert.equal(frame.scene.location,'渡口');
  assert.equal(frame.scene.time,'未时');
  assert.doesNotMatch(frame.scene.summary,/上船|选项/);
});

test('连续两次人物冲突至多重试一次，拒绝进入交付环节',async()=>{
  let calls=0;
  const broken={content:'少女正是小青。'};
  await assert.rejects(AgentService.prototype.guardAgreementResult.call({
    completeWithFallback:async()=>{calls++;return broken;}
  },{assistantResult:broken,assembled:{journey:{actors},messages:[]}}),/剧情校验未通过/);
  assert.equal(calls,1);
});

test('上轮已有独立选项时使用实际按钮，不将加粗的选项说明保存为场景',async()=>{
  const {reconcileJourneyMenu}=await import('../server/agent/journeyGuard.js');
  const reply={content:'夜雨。\n**选项1**：雨声渐响。\n**选项2**：水面起波。',recommendedActions:['听雨','观察水面']};
  assert.equal(resolveJourneyChoice('选项2',reply.content,reply.recommendedActions),'观察水面');
  assert.equal(storyOnly(reply.content),'夜雨。');
  reconcileJourneyMenu(reply);
  assert.equal(reply.content,'夜雨。');
});

test('世界书有明确动作的人物计入场景，未选行动和被谈及的人物不计入',()=>{
  const frame = deriveConservativeNarrativeTurnFrame({
    content:'小青朝你行礼。“小蓝上前。”\n>选项一：小蓝转身',
    profiles:[...entries,{title:'人物详情：小蓝'}]
  });
  assert.deepEqual(frame.scene.presentActors,['小青']);
});
