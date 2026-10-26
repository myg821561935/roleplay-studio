import { attributedQuotes } from '../simulation/commitmentDialogue.js';
const escape=value=>String(value||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

// Only flag a concrete claim of an answer immediately after an NPC asks the
// player a new question in this same generated message. History, third-party
// replies, hypothetical narration and explicit co-writing requests are not
// evidence of a fabricated player response.
export function inspectInventedPlayerReply(content, memory={}, userMessage='') {
  const source=String(content||''),user=String(userMessage?.content??userMessage??'');
  if(/(?:替我|代我|帮我)(?:回答|作答|回复)|(?:由你|请你)(?:替我|代我)(?:回答|作答)/u.test(user))return [];
  const player=memory?.worldState?.protagonist?.name||'';
  const actors=[...new Set((memory?.simulation?.actors||[]).map(x=>x.name).filter(Boolean))];
  if(!player || !actors.length)return [];
  const quotes=[...source.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)];
  const attributed=new Set(actors.filter(x=>x!==player).flatMap(counterparty=>attributedQuotes({content:source,counterparty,player,actors}).map(x=>x.index)));
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i],value=q[1]||q[2]||q[3];
    if(!attributed.has(q.index) || !/[？?]/u.test(value) || !/你(?!们)/u.test(value))continue;
    if(/(?:刚才|之前|先前|曾经|昨日|昨天|回忆|如果|假如|要是)/u.test(value))continue;
    if(actors.some(name=>name!==player && value.includes(name)))continue;
    const after=source.slice(q.index+q[0].length,quotes[i+1]?.index??source.length).slice(0,350);
    const claim=/(?:听完|听了|听过)[^。！？\n]{0,10}(?:答复|回答|回应|作答)|等到[^。！？\n]{0,10}(?:答复|回答|回应|作答)(?:之后|以后|后)/u.exec(after);
    if(!claim)continue;
    const clause=after.slice(Math.max(0,after.lastIndexOf('。',claim.index)+1),claim.index);
    if(/(?:没有|没|未|不曾|尚未|还没|假如|如果|要是|等待|等候|想起|回忆|昨日|昨天|以前|先前|他|自己的|心中)[^。！？\n]{0,18}$/u.test(clause))continue;
    if(actors.some(name=>name!==player && new RegExp(`${escape(name)}(?:先|已经|随后)?(?:回答|答道|回应|说了|作答)`,'u').test(after.slice(0,claim.index))))continue;
    return [{kind:'invented-player-answer',evidence:'角色刚向玩家提出问题，正文却写成已经听到玩家回答；本轮玩家并未提供该回答。请保留问题并等待玩家，不替玩家回答或跳过回应。'}];
  }
  return [];
}
