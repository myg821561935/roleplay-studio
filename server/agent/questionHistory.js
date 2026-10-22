import { resolveActingPerson } from '../simulation/actorReferences.js';
const interrogative=/谁|什么|多少|是否|为何|怎么|哪里|哪一|几位|吗[？?]?|能不能|可不可以|要不要|答不答|是.+还是/u;
const question={test:value=>interrogative.test(value) && (/[？?]/u.test(value) || /想知道|得先知道|想问|请问|敢问|我问|问道|询问/u.test(value))};
const prose=value=>String(value||'').replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu,'');
function speakerBefore(content, index, actors) {
 const before=prose(content.slice(0,index));
 const clause=before.split(/[。！？\n]/u).map(x=>x.replace(/[*：:\s]/gu,'')).filter(Boolean).at(-1)||'';
 return resolveActingPerson({content:before,quote:clause,actors});
}
export function buildQuestionHistory(messages=[],actors=[],player='') {
 const events=[];
 for(const message of messages){
  if(message.excluded||message.contextExcluded||message.aborted)continue;
  if(message.role==='user'){
   if(question.test(message.content))events.push({speaker:player,question:message.content,sourceMessageId:message.id});
   continue;
  }
  if(message.role!=='assistant')continue;
  const content=String(message.content||'');
  for(const quote of content.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)){
   const value=quote[1]||quote[2]||quote[3];if(!question.test(value))continue;
   const speaker=speakerBefore(content,quote.index,actors);
   if(speaker && speaker!==player)events.push({speaker,question:value,sourceMessageId:message.id});
  }
 }
 return events.slice(-12);
}
function sameQuestion(a,b){
 const normalize=v=>String(v).replace(/[^\p{Script=Han}a-zA-Z0-9]/gu,'');
 const x=normalize(a),y=normalize(b);
 // Literal shared topic spans only; no fuzzy attribution of generic questions.
 for(let i=0;i<=x.length-6;i++)if(y.includes(x.slice(i,i+6)))return true;
 return false;
}
export function inspectQuestionAttribution(content,memory,user='') {
 const player=memory?.worldState?.protagonist?.name,events=memory?.sceneContinuity?.questions||[],issues=[];
 for(const claim of String(content).matchAll(/(?:你(?:刚才|方才|之前|先前)|(?:刚才|方才|之前|先前)你)(?:曾|还|已经)?问(?:过)?(?:我)?([^。！？」”]{0,100})/gu)){
  const before=String(content).slice(0,claim.index),prefix=before.slice(-100);
  if(/(?:不是|并非|没有说|没说|否认)[^。！？]{0,10}$/u.test(prefix))continue;
  const names=[player,...(memory.simulation?.actors||[]).map(x=>x.name)].filter(Boolean);
  if(names.some(name=>name!==player && (prefix.includes(`对${name}说`) || prefix.includes(`问${name}`))))continue;
  if(question.test(user)&&sameQuestion(claim[1],user))continue;
  const elliptical=/^(?:的)?(?:那句|那件事|那个问题|那句话)/u.test(claim[1]);
  let matches=events.filter(event=>event.sourceMessageId&&sameQuestion(claim[1],event.question));
  if(elliptical && !matches.length){
   // An omitted topic may refer only to the latest uniquely recorded question
   // turn. Competing questions or a fresh player question stay unresolved.
   if(question.test(user))continue;
   const latestId=events.at(-1)?.sourceMessageId;
   matches=events.filter(event=>event.sourceMessageId===latestId);
   if(matches.length!==1 || (matches[0].question.match(/[？?]/gu)||[]).length>1)continue;
  }
  const latest=matches.at(-1);
  const speaker=speakerBefore(String(content),claim.index,names);
  if(latest && latest.speaker!==player && (!elliptical || speaker===latest.speaker))issues.push({kind:'question-speaker-reversed',evidence:`此前提出该问题的是${latest.speaker}，不是${player}。原话：${latest.question}。不要把NPC问玩家的事倒写成玩家问NPC。`});
 }
 return issues;
}
