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
  // A generated player quotation may restate the user's message, but cannot
  // add a new conditional promise to act immediately after an NPC's decision.
  // Only attribute text to the player when the dialogue resolver has evidence.
  if(!/(?:替我|代我|帮我)(?:说|表达|决定|承诺|写)|(?:由你|请你)(?:替我|代我)(?:说|表达|决定|承诺)/u.test(user)) {
    const playerQuotes=attributedQuotes({content:source,counterparty:player,player,actors});
    for(const q of playerQuotes) {
      const promise=q.text.match(/(?:你若|你要是|如果你|若你)(?:应|答应|同意|接受)[^。！？；;]{0,18}[，,]?(?:我|本人)(?:此刻|现在|当即|马上|立刻|这就|就|便){1,3}(?:把|将)?[^。！？；;]{0,15}(?:取出来|取出|拿出来|拿出|交给|交出|递给|放进|放下)/u);
      if(!promise || /(?:我|本人)(?:不|不会|暂不|不打算)/u.test(promise[0]))continue;
      const userPromise=user.match(/(?:你若|你要是|如果你|若你)(?:应|答应|同意|接受)[^。！？；;]{0,18}[，,]?(?:我|本人)(?:此刻|现在|当即|马上|立刻|这就|就|便){1,3}(?:把|将)?[^。！？；;]{0,15}(?:取出来|取出|拿出来|拿出|交给|交出|递给|放进|放下)[^。！？；;]{0,12}/u);
      const kind=value=>/(?:取出来|取出|拿出来|拿出)/u.test(value)?'take':/(?:交给|交出|递给)/u.test(value)?'handover':/(?:放进|放下)/u.test(value)?'place':'';
      const object=promise[0].match(/丹|信|剑|灯|玉牌|药|钱|钥匙/u)?.[0]||'';
      if(user.includes(promise[0]) || (userPromise && object && userPromise[0].includes(object) && kind(userPromise[0])===kind(promise[0])))continue;
      return [{kind:'invented-player-intent',evidence:'正文替玩家补写了条件成立后立即行动的承诺，但玩家本轮没有表达或授权该意愿；保留玩家自己的决定，不代为承诺。'}];
    }
  }
  const quotes=[...source.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)];
  const attributed=new Set(actors.filter(x=>x!==player).flatMap(counterparty=>attributedQuotes({content:source,counterparty,player,actors}).map(x=>x.index)));
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i],value=q[1]||q[2]||q[3];
    if(!attributed.has(q.index) || !/[？?]/u.test(value) || !/你(?!们)/u.test(value))continue;
    if(/(?:刚才|之前|先前|曾经|昨日|昨天|回忆|如果|假如|要是)/u.test(value))continue;
    if(actors.some(name=>name!==player && value.includes(name)))continue;
    const beforeQuestion=source.slice(Math.max(0,q.index-100),q.index);
    if(actors.some(name=>name!==player && new RegExp(`(?:对|向|朝)${escape(name)}(?:说|问|道|询问)[：:\\s]*$`,'u').test(beforeQuestion)))continue;
    const after=source.slice(q.index+q[0].length,quotes[i+1]?.index??source.length).slice(0,350);
    // Adjacent unlabelled short dialogue can itself be the player's answer.
    // Limit implicit alternation to a numerical reply to a numerical question;
    // another named speaker, an NPC's explicit continuation, or an answer
    // actually provided by the player prevents that inference.
    const next=quotes[i+1];
    if(next) {
      const answer=(next[1]||next[2]||next[3]||'').trim();
      const between=source.slice(q.index+q[0].length,next.index);
      const suffix=source.slice(next.index+next[0].length,next.index+next[0].length+70);
      const explicitPlayer=new RegExp(`(?:${escape(player)}|我)(?:回答|答道|答|回应|说|说道)[：:\\s]*$`,'u').test(between);
      const otherSpeaker=actors.filter(name=>name!==player).some(name=>new RegExp(`${escape(name)}(?:回答|答道|答|回应|说|说道)[：:\\s]*$`,'u').test(between)
        || new RegExp(`^\\s*${escape(name)}(?:回答|答道|答|回应|说|说道)`,'u').test(suffix));
      const numericQuestion=/(?:几|多少)(?:枚|颗|个|封|张|把|件|块|份|盏|只|人)?[？?]/u.test(value);
      const numericAnswer=/^[一二两三四五六七八九十百\d]+(?:枚|颗|个|封|张|把|件|块|份|盏|只|人)?[。！!]?$/u.test(answer);
      const impliedPlayer=numericQuestion && numericAnswer && /^[\s*]*$/u.test(between);
      const answerText=answer.replace(/[。！!]+$/u,'');
      const userAlreadyAnswered=answerText && user.includes(answerText)
        && new RegExp(`(?:我|${escape(player)})(?:回答|答道|答|回应|说)[：:\\s]{0,4}${escape(answerText)}`,'u').test(user);
      if(!otherSpeaker && !userAlreadyAnswered && (explicitPlayer || impliedPlayer))return [{kind:'invented-player-answer',evidence:'角色刚向玩家提出问题，正文却直接替玩家写出了回答；本轮玩家并未提供该回答。请保留问题并等待玩家，不替玩家作答。'}];
    }
    const claim=/(?:听完|听了|听过)[^。！？\n]{0,10}(?:答复|回答|回应|作答)|等到[^。！？\n]{0,10}(?:答复|回答|回应|作答)(?:之后|以后|后)/u.exec(after);
    if(!claim)continue;
    const clause=after.slice(Math.max(0,after.lastIndexOf('。',claim.index)+1),claim.index);
    if(/(?:没有|没|未|不曾|尚未|还没|假如|如果|要是|等待|等候|想起|回忆|昨日|昨天|以前|先前|他|自己的|心中)[^。！？\n]{0,18}$/u.test(clause))continue;
    if(actors.some(name=>name!==player && new RegExp(`${escape(name)}(?:先|已经|随后)?(?:回答|答道|回应|说了|作答)`,'u').test(after.slice(0,claim.index))))continue;
    return [{kind:'invented-player-answer',evidence:'角色刚向玩家提出问题，正文却写成已经听到玩家回答；本轮玩家并未提供该回答。请保留问题并等待玩家，不替玩家回答或跳过回应。'}];
  }
  return [];
}
