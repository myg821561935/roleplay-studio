import { continuityProse } from '../agent/sceneContinuity.js';

const escape=value=>String(value||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export const offerDeadline=value=>String(value||'').match(/(?:到|至)(?:今日|今天)?(午前|午后|(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时(?:初|末|前)?|明日|明天)/u)?.[1]||'';

export function attributedQuotes({content='',counterparty='',player='',actors=[]}={}) {
  if(!counterparty)return [];
  const source=String(content||''),people=[...new Set([counterparty,player,...actors].filter(Boolean))];
  const names=people.map(escape).join('|');
  const subject=new RegExp(`(?:^|[。！？\\n，,；;*])\\s*(${names})([^。！？\\n，,；;*]*)`,'gu');
  const result=[];
  for(const q of source.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)) {
    const prior=continuityProse(source.slice(0,q.index));
    // Quoted words in a narrated denial or hypothetical are not an utterance.
    // E.g. “没有立刻答‘好’” explicitly says the character did not say it.
    const beforeQuote=prior.split(/[。！？\n；;]/u).at(-1)||'';
    if (/(?:没有|并未|尚未|未曾|不曾|不会|不|没)(?:立刻|马上|立即|急着|直接|再|曾)?(?:答|说|应|回答|回应|开口说)\s*$/u.test(beforeQuote)
      || /(?:准备|打算|想要|试图|假如|如果|要是)[^，,；;。！？]{0,12}(?:答|说|应|回答|回应)\s*$/u.test(beforeQuote)) continue;
    const hits=[...prior.matchAll(subject)].filter(x=>x[2].trim() && (!/^\s*(?:的(?!声音)|手里|身上|面前)/u.test(x[2])
      // A named person's body performing an action can anchor the nearby
      // pronoun continuing that same person's actions. Possession alone, or
      // another person's action on that body part, is not a speaker cue.
      || (/^\s*的(?:手|手指|指尖|目光|眼睛|眼神|肩膀|身子)(?:停|顿|收|抬|垂|落|移|转)/u.test(x[2])
        && new RegExp(`^[^。！？\\n]{0,80}[。！？](?:(?!(?:${names}))[^\\n]){0,80}(?:她|他)(?:数|放|抬|转|看|望|停|顿|收|开口|说|问|答)`,'u').test(prior.slice(x.index+x[0].length))))
      // A finished remark inside a temporal subordinate clause is an earlier
      // event, not an attribution of the following dialogue.
      && !/^\s*(?:把|将)[^，,；;。！？]{0,24}(?:说完|讲完|问完|说毕)(?:的)?(?:时候|时|之后|以后|后)$/u.test(x[2].trim())
      // The listener can resume an already described manual task after the
      // player's finished remark; do not promote that remark to next speaker.
      && !(x[1]===player && /^\s*(?:把|将)[^，,；;。！？]{0,24}(?:说完|讲完|问完|说毕)$/u.test(x[2].trim())
        && /^\s*[，,]\s*她手上没停/u.test(prior.slice(x.index+x[0].length))
        && new RegExp(`${escape(counterparty)}(?:(?!(?:${names}))[^\\n]){0,180}(?:正拿|拿着|手里拿着)[^。！？\\n]{0,30}(?:秤|工具|笔)`,'u').test(prior.slice(0,x.index))));
    const last=hits.at(-1);
    // A short reply can be followed immediately by a named, italicized speaker
    // beat (“「可以。」*苏月白抬头…*「随时取。」”). An explicit speech
    // attribution before the quote always wins over the following action.
    const short=/^(?:可以|好|行|成|定了|依你|就依你)[。！!]?$/u.test((q[1]||q[2]||q[3]).trim());
    const explicitBefore=prior.match(new RegExp(`(${names})(?:说|问|答|答道|说道|开口|回答|应道|笑道)[：:\\s]*$`,'u'))?.[1];
    const following=source.slice(q.index+q[0].length);
    const after=short ? following.match(new RegExp(`^\\s*\\*+\\s*(${names})(?=[^*\\n]{1,200}\\*+\\s*[「“『])`,'u'))?.[1] : '';
    // Markdown may close the quote's emphasis and start a new paragraph
    // before explicitly naming the speaker (“*「成。」*\n\n*苏月白…答得干脆*”).
    // Only direct speech attribution counts, not a nearby listener's action.
    const afterText=following.replace(/^[\s*]+/u,'');
    const afterClause=short ? afterText.match(new RegExp(`^(${names})([^。！？\\n*]{0,100})(?:答得|答道|应道|回答|回应|说道|说得|应声|答了一声)`,'u')) : null;
    const beforeAttribution=afterClause?.[2]||'';
    const hasOtherSpeaker=afterClause && people.some(name=>name!==afterClause[1] && beforeAttribution.includes(name));
    const explicitlyAfter=afterClause && !hasOtherSpeaker && !/(?:客人|伙计|学徒|药僮|旁人|另一人|没有|并未|未曾|不曾|没|不)(?:[^，,；;]{0,12})$/u.test(beforeAttribution) ? afterClause[1] : '';
    // An observer may be the last named person without becoming the next
    // speaker. A short reply followed by the prior actor closing their ledger
    // and continuing “我这边…” can be attributed to that actor only when
    // the player is explicitly observing rather than speaking.
    const recent=prior.slice(-260);
    const observer=short && last?.[1]===player && new RegExp(`${escape(player)}[^。！？\\n]{0,35}(?:看不清|看见|看到|望见|只看见)`,'u').test(recent)
      && new RegExp(`${escape(counterparty)}[^\\n]{0,180}(?:账|册|簿)`,'u').test(recent)
      && !people.filter(name=>name!==player && name!==counterparty).some(name=>recent.includes(name))
      && /^\s*(?:她|他)把(?:账册|簿册|账本|册子)(?:合上|收起|放下)[，,]\s*[「“『]我(?:这边|这里)/u.test(following);
    const speaker=explicitBefore||explicitlyAfter||after||(observer?counterparty:'')||last?.[1];
    if(speaker!==counterparty)continue;
    if((explicitlyAfter || after || observer) && !explicitBefore){result.push({text:q[1]||q[2]||q[3],quote:q[0],index:q.index});continue;}
    if(!last)continue;
    const tail=prior.slice(last.index+last[0].length);
    if(/(?:客人|顾客|伙计|店员|药僮|学徒|徒弟|少年|少女|陌生人|路人|旅人|旁人|另一人)[^。！？\n*]{0,70}(?:说|道|问|开口|出声|哎了一声|声音(?:压|低|响|传))/u.test(tail))continue;
    result.push({text:q[1]||q[2]||q[3],quote:q[0],index:q.index});
  }
  return result;
}

// Explicitly numbered alternatives are independent proposals. Store literal
// source spans and only attach an immediately following quote when it clearly
// continues that option; unrelated or mixed-option remarks stay in history.
export function counterpartyEnumeratedOffers(options={}) {
  const source=String(options.content||''), quotes=attributedQuotes(options), choices=[];
  const marker=/(?:^|[。！？；;])\s*第([一二三四1234])(?:条|种|个方案)(?=[，,：:、\s])/gu;
  const label=n=>`第${'一二三四'[n-1]}条`;
  for(const q of quotes) {
    if(q.quote.length>1000)continue;
    const found=[...q.text.matchAll(marker)];
    for(let i=0;i<found.length;i++) {
      const m=found[i],n='一二三四'.includes(m[1])?'一二三四'.indexOf(m[1])+1:Number(m[1]);
      const terms=q.text.slice(m.index,found[i+1]?.index??q.text.length).trim();
      if(terms.length<8 || terms.length>600 || /(?:只是举例|假设有|假如有|可能有)/u.test(terms.slice(0,20)))continue;
      choices.push({title:label(n),kind:'enumerated',ordinal:n,terms,quote:q.quote,index:q.index,details:[]});
    }
  }
  if(choices.length<2 || choices[0].ordinal!==1 || choices.some((x,i)=>x.ordinal!==i+1))return [];
  const first=choices[0].index,last=choices.at(-1).index;
  const framing=source.slice(Math.max(0,first-180),first);
  // Numbered rules or historical examples are not necessarily proposals.
  // Require a choice invitation or concrete actions in every alternative.
  if(choices.some(x=>/(?:假设|假如|举例|曾经|以前|过去|当年)/u.test(x.terms.slice(0,40))))return [];
  const invited=/(?:给你|提供|提出|有|你自己|你来)[^。！？]{0,30}(?:两条路|两条|两种|两个方案|选择|方案)/u.test(framing);
  const actionable=choices.every(x=>/(?:寄存|保管|托寄|借|收|带走|放|取|给你|交给你|帮你|替你|让你)/u.test(x.terms));
  if(!invited && !actionable)return [];
  // Do not join choices across a quotation by someone whose speaker was not
  // attributable to this counterparty.
  const quoted=[...source.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)].filter(q=>q.index>=first && q.index<=last);
  if(quoted.some(q=>!quotes.some(x=>x.index===q.index)))return [];
  for(let i=0;i<choices.length;i++) {
    const current=choices[i],end=choices[i+1]?.index??Infinity;
    for(const q of quotes.filter(x=>x.index>current.index && x.index<end)) {
      if(current.details.length>=2 || q.index-(current.index+current.quote.length)>250)break;
      const mixed=/第[一二三四1234](?:条|种|个方案)/u.test(q.text);
      const direct=/^(?:这条路|这条方案|这一条|这条)/u.test(q.text.trim());
      const borrowed=/(?:借你|借给你)[^。！？]{0,8}(?:地方|柜|格)/u.test(current.terms)
        && /钥匙/u.test(q.text) && /(?:柜|格|锁|放|取)/u.test(q.text);
      if(!mixed && (direct||borrowed) && q.text.length<=600)current.details.push(q.quote);
    }
  }
  const shared=quotes.filter(q=>q.index>last && q.index-last<=400 && q.text.length<=600
    && choices.every(x=>new RegExp(`第(?:${'一二三四'[x.ordinal-1]}|${x.ordinal})(?:条|种|个方案)`,'u').test(q.text)))
    .slice(0,2).map(q=>q.quote);
  for(const choice of choices)if(shared.length)choice.sharedContext=shared;
  return choices.map(({index,...choice})=>choice);
}

// A counteroffer is stored verbatim, never reconstructed from a model summary.
// Only the narrow, explicit lending of a cabinet with a stated time is inferred;
// ambiguous speakers, hypothetical offers, and refusals remain unrecorded.
export function counterpartyCabinetOffers(options={}) {
  const result=[];
  for(const q of attributedQuotes(options)) {
    if(q.text.length>600 || !/柜/u.test(q.text) || !offerDeadline(q.text))continue;
    // An offer's use period is not the same as how long an NPC reserves it
    // while waiting for an answer (“我给你留到巳时末”).
    if(!/(?:从现在起|借给你|让给你|借用|使用|用|存放|寄存)[^。！？；;]{0,36}(?:到|至)(?:今日|今天)?(?:午前|午后|(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时(?:初|末|前)?|明日|明天)/u.test(q.text))continue;
    const offer=q.text.match(/(?:地方我让给你|我(?:把|将)?[^。！？；;]{0,16}(?:借给|让给|给)你|你自己(?:放进去|上锁|锁上))/u);
    if(!offer)continue;
    const before=q.text.slice(0,offer.index).split(/[。！？；;，,]/u).at(-1)||'';
    if(/(?:不|不会|不能|不愿|拒绝|如果|假如|要是|假设|可能|也许|或许|准备|打算|想)[^，,；;。！？]{0,12}$/u.test(before)
      || /(?:不|不会|不能|不愿|拒绝|如果|假如|要是|假设|可能|也许|或许|准备|打算|想)[^，,；;。！？]{0,12}(?:借给|让给|给你|放进去|上锁|锁上)/u.test(offer[0]))continue;
    result.push({title:'借柜',kind:'cabinet',terms:q.text,quote:q.quote});
  }
  return result;
}

// An explicitly self-operated deposit with the custodian not handling the
// item may differ from delegated custody. Keep the spoken terms and a nearby
// explicit retrieval/deadline quote; never invent a transfer or agreement.
export function counterpartySelfStoreOffers(options={}) {
  const source=String(options.content||''),quotes=attributedQuotes(options),offers=[];
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i], text=q.text;
    if(text.length>600 || /如果|假如|要是|假设|也许|可能|打算|准备/u.test(text))continue;
    const namesItem=/(?:丹|药|信|玉牌|物品|东西)/u.test(text);
    const selfPlacement=/(?:丹|药)(?:你)?自己(?:来)?放|你自己(?:把|将)?[^。！？；;，,]{0,12}(?:丹|药)[^。！？；;，,]{0,8}放/u.test(text)
      || namesItem && /你自己(?:来)?放(?=[，,。；;！!]|(?:它|丹|药|信|玉牌|物品|东西|进去|进|入))/u.test(text);
    if(!selfPlacement)continue;
    if(!/(?:我|本铺|本店)(?:不|不会|不能)(?:经手|收下|收丹|接手|代管|保管|碰(?=[，,。；;！!]|(?:(?:你|您)(?:的)?)?(?:丹|药|它|这枚|那枚|东西)))/u.test(text))continue;
    if(/(?:我|本铺|本店)(?:不|不会|不能)(?:经手|收下|收丹|接手|代管|保管|碰)[^。！？；;]{0,12}[？?]/u.test(text))continue;
    if(/(?:不必|不用|无需|不要|不需要)[^。！？；;，,]{0,8}自己(?:来)?放/u.test(text))continue;
    if(/(?:我|本铺|本店)(?:仍|依然|仍然|会|负责|替你|代你){1,4}(?:负责)?(?:代管|保管)/u.test(text))continue;
    const details=[],pendingQuestions=[];let time=text.match(/(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时(?:之前|以前|前|初|末)?|午前|午后|明日|明天/u)?.[0]||'';const next=quotes[i+1],previous=quotes[i-1];
    if(!time && previous && q.index-(previous.index+previous.quote.length)<=200 && !/[「」“”『』]/u.test(source.slice(previous.index+previous.quote.length,q.index))
      && (/(?:这|那|此)(?:一)?(?:格|柜|匣|盒)[^。！？；;]{0,40}(?:取|拿)/u.test(previous.text)
        || /(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时(?:之前|以前|前)?[^。！？；;]{0,40}(?:取|拿)/u.test(previous.text))) {
      const precedingTime=previous.text.match(/(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时(?:之前|以前|前|初|末)?|午前|午后|明日|明天/u)?.[0]||'';
      if(precedingTime){time=precedingTime;details.push(previous.quote);}
    }
    if(next && next.index-(q.index+q.quote.length)<=240 && !/[「」“”『』]/u.test(source.slice(q.index+q.quote.length,next.index))
      && /(?:你要取|你想取|自己(?:来)?(?:取|拿)|自行(?:取|拿))/u.test(next.text)
      && !/(?:如果|假如|要是|也许|可能|打算|准备)/u.test(next.text)) {
      details.push(next.quote);time=next.text.match(/(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时(?:之前|以前|前|初|末)?|午前|午后|明日|明天/u)?.[0]||'';
    }
    for(const follow of quotes.slice(i+1,i+3)) {
      if(follow.index-(q.index+q.quote.length)>300)break;
      const gap=source.slice(q.index+q.quote.length,follow.index);
      const intervening=[...gap.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)];
      if(intervening.some(x=>!quotes.some(other=>other.index===q.index+q.quote.length+x.index)))break;
      if(/(?:如果|假如|要是)[^。！？；;]{0,100}(?:空着|空的|未放|没放)[^。！？；;]{0,35}(?:收回|撤回|不留)/u.test(follow.text)
        && /(?:你能应吗|你同意吗|你接受吗|可以吗)[？?]/u.test(follow.text) && !details.includes(follow.quote)){details.push(follow.quote);pendingQuestions.push(follow.quote);}
    }
    offers.push({title:'自行存取',kind:'self-storage',terms:text,quote:q.quote,details,time,pendingQuestions});
  }
  return offers;
}

// Preserve an explicit self-service option independently of the specific
// object or fixture. The action, limits and any nearby disclaimer remain exact
// source evidence; they are not an executed deposit or player consent.
export function counterpartySelfPlacementOffers(options={}) {
  const source=String(options.content||''),quotes=attributedQuotes(options),offers=[];
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i], value=q.text;
    if(value.length>600 || /如果|假如|要是|假设|也许|可能|打算|准备|[？?]/u.test(value))continue;
    const action=value.match(/你(?:要|想|若)(挂|放|存|寄|摆|搁)(?:就|便|可以|可)(?:你)?自己(?:挂|系|放|摆|搁|存)/u);
    if(!action || !/(?:我|本铺|本店)(?:不|不会|不能)(?:替你|代你)?(?:经手|碰|收|负责|代管|保管|赔)/u.test(value))continue;
    const previous=quotes[i-1], gap=source.slice(previous?previous.index+previous.quote.length:Math.max(0,q.index-200),q.index);
    const placeMatch=!/[「」“”『』]/u.test(gap)
      ? gap.match(/([\u4e00-\u9fff]{1,3}(?:环|钩|架|柜|格|袋|台|箱|匣))(?:空出来|腾出来|空着|留给你)/u)
        || gap.match(/(?:指着|指向|腾出|让出)([\u4e00-\u9fff]{1,3}(?:环|钩|架|柜|格|袋|台|箱|匣))/u)
      : null;
    if(!placeMatch && !/药囊|药袋|信封|信件|玉牌|丹药|木匣|布袋|包裹|东西/u.test(value))continue;
    const details=[];const next=quotes[i+1];
    if(next && next.index-(q.index+q.quote.length)<=240 && !/[「」“”『』]/u.test(source.slice(q.index+q.quote.length,next.index))
      && /(?:出了什么事|出了事|丢失|丢了|损失|损坏)[^。！？；;]{0,24}(?:别来找我|我不负责|不负责|不赔)/u.test(next.text)
      && !/如果|假如|也许|可能|[？?]/u.test(next.text))details.push(next.quote);
    offers.push({title:action[1]==='挂'?'自行悬挂':'自行存放',kind:'self-placement',terms:value,quote:q.quote,
      place:placeMatch?.[1]||'',placeEvidence:placeMatch?.[0]||'',details});
  }
  return offers;
}

// A directly spoken alternative storage duration is another distinct offer.
// The caller compares its deadline with the pending proposal before recording.
export function counterpartyStorageOffers(options={}) {
  const result=[];
  for(const q of attributedQuotes(options)) {
    if(q.text.length>600 || !offerDeadline(q.text))continue;
    const offer=q.text.match(/(?:我|本铺|本店|药铺)(?:只能|只|最多|可以|愿意|能|会|替你|代你|免费|就){1,5}(?:替你|代你)?(?:保管|代管|寄存|收存)/u);
    if(!offer || /(?:不|不会|不能|不愿|拒绝|如果|假如|要是|假设|可能|也许|或许|准备|打算|想)[^，,；;。！？]{0,12}(?:保管|代管|寄存|收存)/u.test(offer[0]))continue;
    const before=q.text.slice(0,offer.index).split(/[。！？；;，,]/u).at(-1)||'';
    if(/(?:不|不会|不能|不愿|拒绝|如果|假如|要是|假设|可能|也许|或许|准备|打算|想)[^，,；;。！？]{0,12}$/u.test(before))continue;
    const extra=q.text.match(/(?:你(?:得|要|需要|须|必须)(?:先)?(?:交|付|给|签|做|办理)?|(?:收取|另收|加收|需要))(押金|保管费|手续费|费用|签字|登记)/u)?.[1]||'';
    result.push({title:'保管',kind:'storage',terms:q.text,quote:q.quote,extra});
  }
  return result;
}

// A specific proof rule for a future dispute is an alternative condition,
// not automatic assent to an unconditional proposal. Keep the original quote.
function disputeCondition(text) {
  const rule=text.match(/(?:出了岔子|发生(?:争议|纠纷)|有(?:争议|纠纷))[^。！？；;]{0,24}(?:只认|仅认)[^。！？；;]{0,18}(?:匣|盒|瓶|袋)/u);
  return rule && !/(?:不|并非|不会|无需|不必|可能|也许|假如|如果)[^。！？；;]{0,12}(?:只认|仅认)/u.test(rule[0]) ? rule : null;
}
export function counterpartyDisputeOffers(options={}) {
  const offers=[];
  for(const q of attributedQuotes(options)) {
    if(q.text.length>600)continue;
    const rule=disputeCondition(q.text);if(!rule)continue;
    const time=q.text.match(/(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时(?:初|末|前)?/u)?.[0]||'';
    offers.push({title:'争议认定',kind:'dispute',terms:q.text,quote:q.quote,marker:rule[0].match(/匣|盒|瓶|袋/u)[0],time});
  }
  return offers;
}

// Preserve explicit information prerequisites as an offer, rather than
// inventing either the requested information or the player's agreement.
function disclosureCondition(text) {
  const ask=/(?:你(?:先)?(?:告诉我|告知我|说明|说清)|(?:先|必须|需要)(?:告诉我|告知我|说明|说清))/u.exec(text);
  if(!ask)return null;
  const before=text.slice(Math.max(0,ask.index-12),ask.index);
  if(/(?:不必|不用|无需|不需要|不要求|不强求|不必先|不用先|无需先|假如|如果|也许|可能)[^。！？；;]{0,8}$/u.test(before))return null;
  const after=text.slice(ask.index);
  if(!/(?:说清了|说清楚(?:了|后)|说明(?:了|后)|告诉我后|告知(?:了|后)|(?:才|才能|方可|方能)[^。！？；;]{0,20}(?:保管|寄存|收存|收下)|(?:我|本铺|本店)[^。！？；;]{0,16}(?:腾|留|给)[^。！？；;]{0,10}(?:柜|抽屉))/u.test(after))return null;
  const facts=[];
  if(/谁炼|炼制人|炼制者|制作者|谁做/u.test(after))facts.push('maker');
  if(/炼给谁用|给谁用|用途|用来做什么|用来干什么/u.test(after))facts.push('purpose');
  if(/为什么|缘由|原因/u.test(after))facts.push('reason');
  return facts.length?facts:null;
}

// The speaker can defer a deposit until a question is answered without naming
// a formal information-disclosure offer. Preserve the exact question and gate
// as an observation; do not invent the answer or the player's consent.
function disclosureQuestionObservations({content='',counterparty='',player='',actors=[],terms='',allowShort=false}={}) {
  if(!allowShort || !/(?:保管|寄存|短存|收存|暂存)/u.test(terms))return [];
  const quotes=attributedQuotes({content,counterparty,player,actors}),notes=[];
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i],text=q.text;
    if(text.length>600 || /假如|如果|要是|也许|可能|曾经|昨天|昨日/u.test(text))continue;
    const gate=/(?:我(?:还|先)?(?:得|需要|必须)|(?:得|需要|必须)先)(?:先)?问(?:清楚|清|明白)(?:了|楚)?再(?:放|收|存|接|保管|收存)|问(?:清楚|清|明白)(?:了|楚)?(?:我)?才(?:安心|放心)(?:放|收|存|接|保管|收存)/u.exec(text);
    if(!gate || /(?:不必|不用|无需|不需要|不要求|不必先|不用先)[^，,；;。！？]{0,10}$/u.test(text.slice(Math.max(0,gate.index-20),gate.index)))continue;
    const following=text.slice(gate.index+gate[0].length),next=quotes[i+1];
    const adjacent=next && next.index-(q.index+q.quote.length)<=240 && !/[「」“”『』]/u.test(String(content).slice(q.index+q.quote.length,next.index));
    const context=adjacent && /(?:为什么|为何|哪里|谁|原因|缘由|是[^。！？]{0,50}还是|[？?])/u.test(next.text) ? next.quote : '';
    if(!/(?:为什么|为何|原因|缘由|是[^。！？]{0,50}还是|[？?])/u.test(following) && !context)continue;
    if(/(?:不必|不用|无需|不需要)(?:回答|说|解释)[^。！？；;]{0,12}(?:也|就)(?:可以|能|可)(?:放|收|存|接)/u.test(following))continue;
    const withdrawn=quotes.slice(i+1).some(next=>next.index-q.index<=260 && /(?:不必|不用|无需|不需要)(?:回答|说|解释)[^。！？；;]{0,12}(?:也|就)(?:可以|能|可)(?:放|收|存|接)/u.test(next.text));
    if(!withdrawn)notes.push({kind:'disclosure-question-gate',quote:q.quote,...(context?{contextQuote:context}:{})});
  }
  return notes.slice(0,3);
}

// An explicit information question followed by “if you won't answer, take it
// back” is a real condition, even when the refusal is spoken in a later quote.
// Preserve both utterances without inventing an answer or accepting new terms.
function disclosureRefusalObservations({content='',counterparty='',player='',actors=[],terms='',allowShort=false}={}) {
  if(!allowShort || !/(?:保管|寄存|短存|收存|暂存|代管)/u.test(terms))return [];
  const source=String(content||''),quotes=attributedQuotes({content,counterparty,player,actors}),notes=[];
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i],text=q.text;
    if(text.length>600 || /(?:不必|不用|无需|不需要|不要求)[^。！？；;]{0,12}(?:答|回答|说|解释)/u.test(text))continue;
    if(!/(?:你)?(?:得|必须|需要|要)(?:先)?(?:答|回答)(?:我)?[^。！？；;]{0,12}/u.test(text)
      || !/(?:给谁|为谁|谁用|用途|用来干什么|用来做什么|为什么|为何|哪里来|谁炼)/u.test(text))continue;
    const next=quotes[i+1];
    if(!next || next.index-(q.index+q.quote.length)>300 || /[「」“”『』]/u.test(source.slice(q.index+q.quote.length,next.index)))continue;
    const following=quotes[i+2];
    const adjacent=following && following.index-(next.index+next.quote.length)<=160
      && !/[「」“”『』]/u.test(source.slice(next.index+next.quote.length,following.index));
    const outcome=next.text+(adjacent?following.text:'');
    if(!/(?:你|您)(?:若|要是|如果)?(?:不肯|不愿|不想|不)(?:答|回答|说|解释)/u.test(outcome)
      || !/(?:收回去|拿回去|不收|不接|不存|不保管|不代管|不守)/u.test(outcome)
      || /(?:不必|不用|无需|不需要)(?:回答|答|说|解释)[^。！？；;]{0,16}(?:也|仍|照样)(?:可以|能|可)?(?:收|存|接|保管)/u.test(outcome))continue;
    const withdrawn=quotes.slice(i+2,i+4).some(later=>later.index-q.index<=400
      && /(?:不必|不用|无需|不需要)(?:回答|答|说|解释)[^。！？；;]{0,16}(?:也|仍|照样)(?:可以|能|可)?(?:收|存|接|保管)/u.test(later.text));
    if(withdrawn)continue;
    notes.push({kind:'disclosure-question-gate',quote:q.quote,contextQuote:next.quote,...(adjacent && !/(?:收回去|拿回去|不收|不接|不存|不保管|不代管|不守)/u.test(next.text)?{outcomeQuote:following.quote}:{})});
  }
  return notes.slice(0,3);
}
export function counterpartyDisclosureOffers(options={}) {
  const offers=[];
  for(const q of attributedQuotes(options)) {
    if(q.text.length>600)continue;
    const facts=disclosureCondition(q.text);if(!facts)continue;
    offers.push({title:'信息披露',kind:'disclosure',terms:q.text,quote:q.quote,facts});
  }
  return offers;
}

function inspectionCondition(value) {
  const text=String(value||'');
  if(/如果|假如|要是|也许|可能|不必|不用|无需|不需要|[？?]/u.test(text))return false;
  return /(?:你(?:必须|需要|得)|(?:必须|需要|得)你)(?:先)?(?:让我|给我|将|把)?[^。！？；;]{0,20}(?:看一眼|看过|验看|查验|检查|验一下)[^。！？；;]{0,32}(?:才能|才可|我才|方能)[^。！？；;]{0,18}(?:收|保管|寄存|接)/u.test(text);
}
export function counterpartyInspectionOffers(options={}) {
  return attributedQuotes(options).filter(q=>q.text.length<=600 && inspectionCondition(q.text))
    .map(q=>({title:'验看条件',kind:'inspection-condition',terms:q.text,quote:q.quote}));
}

function retrievalCondition(value) {
  const text=String(value||'');
  if(/如果|假如|要是|也许|可能|不必|不用|无需|不需要|[？?]/u.test(text))return false;
  return /你(?:必须|需要|得)(?:先)?(?:报|说|告知|出示|提供|登记)[^。！？；;]{0,18}(?:才能|才可|方可)[^。！？；;]{0,12}(?:取回|取走|拿回|领回)/u.test(text);
}
export function counterpartyRetrievalOffers(options={}) {
  return attributedQuotes(options).filter(q=>q.text.length<=600 && retrievalCondition(q.text))
    .map(q=>({title:'取回条件',kind:'retrieval-condition',terms:q.text,quote:q.quote}));
}

// An explicit alternative that closes access until the custodian returns
// changes an unrestricted retrieval proposal; retain the original quote for
// the player's decision without claiming that the planned departure happened.
function availabilityAlternatives({content='',counterparty='',player='',actors=[]}={}) {
  return attributedQuotes({content,counterparty,player,actors}).filter(q=>{
    const text=q.text;
    if(text.length>600 || /如果|假如|要是|也许|可能|过去|曾经|昨天|昨日|[？?]/u.test(text))return false;
    if(!/要么[^。！？；;]{0,100}(?:落锁|锁店|关门|锁门)[^。！？；;]{0,100}(?:回来|返回)[^。！？；;]{0,20}(?:开给你|开锁|开柜|取回)/u.test(text)
      || !/要么[^。！？]{0,180}要么/u.test(text))return false;
    if(/(?:不|不用|不必|无需|不会|没有)[^，,。！？；;]{0,8}(?:落锁|锁店|关门|锁门)/u.test(text)
      || /(?:随时|任何时候)[^。！？；;]{0,15}(?:都能|都可以|仍可|仍能)(?:取|拿|开)/u.test(text))return false;
    return true;
  }).slice(0,3).map(q=>({kind:'availability-alternative',quote:q.quote}));
}

// A planned closure can affect a promise of unrestricted retrieval, but
// does not itself prove the player cannot enter or that the NPC has left.
// Preserve the attributed statement as uncertain until access is clarified.
function pickupAccessObservations({content='',counterparty='',player='',actors=[]}={}) {
  const quotes=attributedQuotes({content,counterparty,player,actors}),notes=[];
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i],text=q.text;
    // A proposed nearby errand followed by a concrete wait affects when the
    // player can retrieve the item, but does not mean the errand has occurred.
    const waitForReturn=/(?:后院|后堂|后间|里间)[^！？；;]{0,100}(?:你|您)(?:若|要是|如果)(?:来|到)[^，,。！？；;]{0,12}[，,][^。！？；;]{0,8}(?:等|等待)(?:半盏茶|一盏茶|一会儿|一会|片刻|一阵|[一二两三四五六七八九十\d]+(?:分钟|刻钟|时辰))/u.exec(text);
    if(text.length<=600 && waitForReturn && !/[？?]|曾经|昨天|昨日/u.test(text)
      && !/(?:不用|不必|无需|不会|不需要)[^，,；;。！？]{0,8}(?:等|等待)/u.test(waitForReturn[0])) {
      notes.push({kind:'pickup-access-uncertain',quote:q.quote});
      continue;
    }
    // A recommendation to choose a time because a call might not be heard is
    // not a proven denial; preserve it when immediate pickup is under discussion.
    const delayedCall=/(?:后堂|后间|里间)[^。！？；;]{0,70}(?:喊|叫|唤)[^。！？；;]{0,30}(?:未必|不一定)[^。！？；;]{0,18}听(?:得)?见[^！？；;]{0,65}(?:最好|建议|尽量)[^。！？；;]{0,35}(?:来取|取回|取走|拿回)/u.test(text);
    if(text.length<=600 && delayedCall && !/[？?]|曾经|昨天|昨日/u.test(text)
      && !/(?:不影响|不妨碍)[^。！？；;]{0,12}(?:取|拿|领)/u.test(text)) {
      notes.push({kind:'pickup-access-uncertain',quote:q.quote});
      continue;
    }
    // Hearing a call from a back room does not itself prove immediate access.
    // Preserve the stated arrangement for clarification without inventing an exit.
    const backRoom=/(?:我)?(?:若|如果|要是)不在(?:柜前|柜台前)[，,][^。！？；;]{0,24}(?:后间|后堂)[^。！？；;]{0,24}(?:喊|唤|叫)(?:我)?一声[^。！？；;]{0,12}(?:听得见|听见)/u.exec(text);
    if(text.length<=600 && backRoom && !/[？?]|曾经|昨天|昨日/u.test(text)
      && !/(?:不必|不用|无需|不需要)[^，,；;。！？]{0,8}(?:喊|唤|叫)/u.test(backRoom[0])
      && !/(?:不影响|不妨碍)[^。！？；;]{0,12}(?:取|拿|领)/u.test(text)) {
      notes.push({kind:'pickup-access-uncertain',quote:q.quote});
      continue;
    }
    // A plan to cross the street and return when called is not a completed
    // departure; its effect on unrestricted retrieval needs clarification.
    const nearbyTrip=/(?:过街|出门|离铺|离开铺子)[^！？；;]{0,30}(?:你(?:喊|唤|叫)(?:我)?一声|你通知我)[^。！？；;]{0,12}我(?:就|便)?回来/u.exec(text);
    if(text.length<=600 && nearbyTrip && !/[？?]|曾经|昨天|昨日/u.test(text)
      && !/(?:不|不会|不必|不用|无需)[^，,；;。！？]{0,8}(?:过街|出门|离铺|离开铺子)/u.test(text.slice(0,nearbyTrip.index+nearbyTrip[0].length))
      && !/(?:不影响|不妨碍)[^。！？；;]{0,12}(?:取|拿|领)|(?:我不在时|过街期间)[^。！？；;]{0,20}(?:可以|能|可)(?:取|拿|领)/u.test(text)) {
      notes.push({kind:'pickup-access-uncertain',quote:q.quote});
      continue;
    }
    // A specifically described conditional closure is a future plan, not an
    // event or proof that retrieval will be denied. Preserve the original words
    // when an unrestricted pickup proposal is pending so it can be clarified.
    const conditional=/(?:这屋里|这间铺子|本铺|店里|药铺|铺子)(?:若|如果|要是)[^。！？；;]{0,55}[，,][^。！？；;]{0,15}我[^。！？；;]{0,24}(?:闭门|关门|落锁|锁门)/u.exec(text);
    if(text.length<=600 && conditional && !/[？?]|曾经|昨天|昨日/u.test(text)
      && !/(?:不|不会|无需|不必|不用)[^，,；;。！？]{0,10}(?:闭门|关门|落锁|锁门)/u.test(conditional[0])
      && !/(?:不影响|不妨碍)[^。！？；;]{0,12}(?:取|拿|领)|(?:关门期间|闭门期间)[^。！？；;]{0,20}(?:可以|能|可)(?:取|拿|领)/u.test(text)) {
      notes.push({kind:'conditional-pickup-access',quote:q.quote});
      continue;
    }
    if(text.length>600 || /如果|假如|要是|也许|可能|曾经|昨天|昨日|[？?]/u.test(text))continue;
    // A definite denial of access remains a guard violation, not merely an
    // uncertain observation that could suppress the existing contract check.
    if(/(?:你|玩家)(?:就|便|也)?(?:取不到|拿不到|不能取|无法取|取不出|拿不出)|(?:必须|只能|须)(?:先)?等(?:我|她|他)[^。！？]{0,12}回来/u.test(text))continue;
    const close=/(?:铺子|药铺|店铺|店面|门店)(?:前后|门口|前门|后门|大门)?(?:都|也|就|便)?(?:会|将|要|得|准备|打算)?(?:上门板|关门|锁门|落锁)/u.exec(text);
    if(!close)continue;
    if(/(?:隔壁|旁边|对面|别家|别人的)(?:的)?$/u.test(text.slice(Math.max(0,close.index-8),close.index)))continue;
    if(/(?:不|不会|不用|不必|无需|没有|并未|尚未)[^，,；;。！？]{0,8}$/u.test(text.slice(0,close.index)))continue;
    const clearAccess=value=>/(?:随时|任何时候|上门板期间|关门期间)[^。！？；;]{0,20}(?:可以|能|可|照样)[^。！？；;]{0,8}(?:取|拿|领)/u.test(value)
      || /(?:不影响|不妨碍)[^。！？；;]{0,12}(?:取|拿|领)/u.test(value);
    if(clearAccess(text) || quotes.slice(i+1,i+3).some(next=>next.index-q.index<=240 && clearAccess(next.text)))continue;
    notes.push({kind:'pickup-access-uncertain',quote:q.quote});
  }
  return notes.slice(0,3);
}

// A bare statement that the custodian will not touch the item can change how
// a deposit is performed, but does not by itself reject a custody arrangement.
function handlingObservations({content='',counterparty='',player='',actors=[],terms=''}={}) {
  if(!/(?:保管|寄存|短存|收存|暂存|代管)/u.test(terms))return [];
  const kinds=['丹','信','剑','玉牌','灯','药囊','包裹'].filter(x=>String(terms).includes(x));
  if(kinds.length!==1)return [];
  const quotes=attributedQuotes({content,counterparty,player,actors}),notes=[];
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i],text=q.text,kind=kinds[0];
    if(text.length>600 || /[？?]|如果|假如|要是|也许|可能|曾经|昨天|昨日/u.test(text))continue;
    const hit=/(?:我(?:不会|不)(?:直接)?(?:碰|触碰|经手)(?:它|这(?:枚|封|件)?(?:丹|信|剑|玉牌|灯|药囊|包裹))|(?:丹|信|剑|玉牌|灯|药囊|包裹)我(?:不会|不)(?:直接)?(?:碰|触碰|经手))/u.exec(text);
    if(!hit || /(?:不是|并非|没有)[^，,；;。！？]{0,5}$/u.test(text.slice(0,hit.index)))continue;
    const explicit=kinds.some(x=>hit[0].includes(x));
    const previous=quotes[i-1],gap=previous?String(content).slice(previous.index+previous.quote.length,q.index):'';
    if(!explicit && !text.includes(kind) && (!previous || gap.length>400 || /[「」“”『』]/u.test(gap) || !previous.text.includes(kind)))continue;
    if(/(?:不碰|不触碰|不经手)[^。！？；;]{0,15}(?:但|不过|仍|也会)[^。！？；;]{0,18}(?:收存|接收|放进)/u.test(text))continue;
    notes.push({kind:'handling-method-uncertain',quote:q.quote});
  }
  return notes.slice(0,3);
}

// A concrete instruction for the player at retrieval may or may not be a
// condition. Preserve its exact source without deciding what the player agreed.
function retrievalObservations({content='',counterparty='',player='',actors=[]}={}) {
  const notes=[];
  for(const q of attributedQuotes({content,counterparty,player,actors})) {
    const text=q.text;if(text.length>600 || /如果|假如|要是|也许|可能|[？?]/u.test(text))continue;
    if(/(?:你(?:来|要|想|前来)(?:取|拿|领)|你取回|取回时|取的时候)[^。！？；;]{0,24}(?:报|说|告知|出示|提供|登记)(?:丹名|药名|名字|姓名|身份|凭证|口令|字据)/u.test(text)
      && !/(?:不必|不用|无需|不需要|可以不|可以|可选择)[^。！？；;]{0,15}(?:报|说|告知|出示|提供|登记)/u.test(text))notes.push({kind:'retrieval-instruction',quote:q.quote});
    // Calling the custodian on retrieval can be a practical instruction or
    // an extra condition; retain it as an observation, not an agreed term.
    const notification=text.match(/(?:你(?:来|要|想|前来)(?:取|拿|领)|你取回|取回时|取的时候)[^。！？；;]{0,24}(?:唤我|叫我|喊我|通知我)(?:一声|一下)?/u)
      || (/(?:你什么时候来[^。！？；;]{0,18}我什么时候还|你随时(?:来)?取)/u.test(text)
        ? text.match(/你(?:唤|叫|喊)(?:我)?一声[^。！？；;]{0,12}我(?:就|便)?出来/u) : null);
    if(notification && !/(?:不必|不用|无需|不需要|不必再|不用再|无需再|别|不要|不(?:用|必)?)[^。！？；;，,]{0,12}(?:唤(?:我)?|叫(?:我)?|喊(?:我)?|通知我)/u.test(notification[0])
      && !/(?:不必|不用|无需|不需要)/u.test(text.slice(notification.index+notification[0].length,notification.index+notification[0].length+8)))notes.push({kind:'retrieval-notification',quote:q.quote});
    if(/(?:只问|会问|要问|问一句)[^。！？；;]{0,12}(?:是不是|是否)[^。！？；;]{0,12}(?:自己|本人|亲自)[^。！？；;]{0,6}(?:来取|取回|领取)/u.test(text)
      && !/(?:不问|不用问|不必问|无需问|不会问)[^。！？；;]{0,18}(?:是不是|是否)/u.test(text))notes.push({kind:'retrieval-identity-question',quote:q.quote});
  }
  return notes.slice(0,3);
}

// An explicit restriction on who may retrieve is a proposed change, not the
// player's acceptance. Preserve the spoken wording; don't infer a handoff or
// that the player intended to delegate. A later clear retraction supersedes it.
function retrievalDelegationObservations({content='',counterparty='',player='',actors=[],terms=''}={}) {
  if (/(?:仅限|只能|必须)(?:你|本人|自己)(?:亲自)?(?:来)?(?:取|领|拿)|不(?:许|准|能)?(?:他人|别人|第三方)?代领/u.test(String(terms))) return [];
  const quotes=attributedQuotes({content,counterparty,player,actors}), notes=[];
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i], value=q.text;
    if(value.length>600 || /如果|假如|要是|也许|可能|[？?]/u.test(value))continue;
    const direct=/(?:不(?:许|准|允许|接受)|不能|不得|禁止)(?:别人|他人|第三方|任何人)?代(?:领|取)|(?:仅限|只限|只能|必须)(?:你|本人|自己)(?:亲自)?(?:来)?(?:取|领|拿)/u.test(value);
    const paired=/(?:我)?不(?:代谁领|替(?:你|别人|他人)转交)/u.test(value) && /你(?:要|来|想)?(?:取|领|拿)[^。！？；;]{0,16}自己[^。！？；;]{0,12}(?:取|领|拿)/u.test(value);
    if(!direct && !paired)continue;
    if(/(?:不禁止|不限制|允许|可以|可由)[^。！？；;]{0,12}(?:代领|代取)/u.test(value) && !paired)continue;
    const later=quotes.slice(i+1).some(next=>next.index-q.index<=400 && /(?:不再限制|取消(?:这项|代领)?限制|可以|允许|可由)[^。！？；;]{0,18}(?:代领|代取)/u.test(next.text));
    if(!later)notes.push({kind:'retrieval-delegation-restriction',quote:q.quote});
  }
  return notes.slice(0,3);
}

// Preserve an ambiguous inspection as spoken evidence, not as a fabricated
// condition or a completed inspection. An adjacent attributed quote can bind
// an otherwise omitted object and is stored verbatim as context.
function inspectionObservations({content='',counterparty='',player='',actors=[],terms=''}={}) {
  const source=String(content),quotes=attributedQuotes({content,counterparty,player,actors}),notes=[];
  const kinds=['丹','信','剑','玉牌','灯'].filter(k=>String(terms).includes(k));if(!kinds.length)return notes;
  for(let i=0;i<quotes.length;i++) {
    const q=quotes[i],text=q.text;
    if(text.length>600 || /如果|假如|要是|也许|可能|打算|准备|[？?]/u.test(text)
      || /(?:不用|无需|不必|不需要|不会|不再)[^。！？；;]{0,8}(?:看|瞧|验|检查)/u.test(text))continue;
    if(!/(?:我(?:还|总|先)?(?:得|需要|必须)|还得|总得|先让我)[^。！？；;]{0,12}(?:看一眼|看一下|看看|瞧一眼|瞧一下|瞧瞧|验看|验一下|查验|检查)/u.test(text))continue;
    if(/窗外|天气|炉火|药炉|锅里|账簿/u.test(text) && !kinds.some(k=>text.includes(k)))continue;
    const next=quotes[i+1], adjacent=next && next.index-(q.index+q.quote.length)<=240
      && !/[「」“”『』]/u.test(source.slice(q.index+q.quote.length,next.index));
    const context=adjacent && kinds.some(k=>next.text.includes(k)) ? next.quote : '';
    if(adjacent && /(?:不用|无需|不必|不需要|不再|不(?:用)?|取消)[^。！？；;]{0,8}(?:看|瞧|验|检查)(?:了|也行|也可以|也成|就好|便是)/u.test(next.text))continue;
    if(!kinds.some(k=>text.includes(k)) && !context)continue;
    notes.push({kind:'inspection',quote:q.quote,...(context?{contextQuote:context}:{})});
  }
  return notes.slice(0,3);
}

// Only explicit, attributable agreement/refusal is evidence. A bare mention,
// speculation, quotation of another person's words, or an unknown speaker is
// deliberately left unresolved. Results are derived from saved prose, so they
// can be reconstructed when the action history is replayed.
export function counterpartyResponse({content='',counterparty='',player='',actors=[],terms='',allowShort=false}={}) {
  if(!counterparty)return null;
  const source=String(content||'');
  const listeners=[...new Set([player,...actors].filter(name=>name && name!==counterparty))].map(escape);
  const otherRefusal=new RegExp(`(?:因为|即使|哪怕|就算|无论|假如|如果|倘若)(?:你|您|他|她|对方|玩家${listeners.length?'|'+listeners.join('|'):''})(?:不应|不答应|不同意|不接受|不接)$`,'u');
  const events=[];let hasChangedTerms=false,previousQuote=null;
  for(const q of attributedQuotes({content,counterparty,player,actors})) {
    const originalTime=offerDeadline(terms),replyTime=offerDeadline(q.text);
    const extra=q.text.match(/(?:你(?:得|要|需要|须|必须)(?:先)?(?:交|付|给|签|做|办理)?|(?:收取|另收|加收|需要))(押金|保管费|手续费|费用|签字|登记)/u)?.[1]||'';
    const extraAt=extra?String(terms).indexOf(extra):-1;
    const explicitlyAgreed=extraAt>=0 && !/(?:不|不要|无需|不用|不收|免)[^，,；;。！？]{0,8}$/u.test(String(terms).slice(Math.max(0,extraAt-12),extraAt));
    const disputeRule=!!disputeCondition(q.text);
    const changedTerms=!!(originalTime && replyTime && originalTime!==replyTime) || !!(extra && !explicitlyAgreed) || disputeRule || !!disclosureCondition(q.text) || inspectionCondition(q.text) || retrievalCondition(q.text);
    hasChangedTerms ||= changedTerms;
    // A later explicit change cannot leave an earlier acceptance of the old
    // terms as the final response. A prior explicit refusal remains a refusal.
    if(changedTerms && events.at(-1)?.decision==='accepted')events.push({decision:'unresolved',quote:q.quote,index:q.index});
    // Two successive quotes from the same character can form one response:
    // a concrete restatement of the offer followed by “那就这样”. Do not
    // bridge another quotation, an uncertain restatement or a different time.
    const gap=previousQuote ? source.slice(previousQuote.index+previousQuote.quote.length,q.index) : '';
    const priorTerms=previousQuote?.text||'';
    const restatedConsent=allowShort && previousQuote && gap.length<=200 && !/[「」“”『』]/u.test(gap)
      && originalTime && offerDeadline(priorTerms)===originalTime && /随时.{0,6}(?:取|领|拿)/u.test(priorTerms)
      && !/(?:不答应|不同意|不接受|不接|如果|假如|可能|也许|[？?])/u.test(priorTerms)
      && /(?:我听着是这样|你说的(?:是)?这样|条件是这样)[，,]?(?:那)?就这样|^(?:那)?就这样(?:[，,。！!]|$)/u.test(q.text.trim())
      && !/(?:不|没有|如果|假如|要是|可能|也许)[^，,；;。！？]{0,12}(?:就这样|听着是这样)|[？?]/u.test(q.text);
    if(restatedConsent && !hasChangedTerms)events.push({decision:'accepted',quote:q.quote.length<=1000?q.quote:q.text.trim(),index:q.index});
    // An unambiguous offer to receive the item and personally return it on
    // request is a response to the uniquely identified custody proposal.
    // Preserve the spoken quote; never infer that the player has delivered it.
    const receiptOffer=allowShort && /你(?:要|想|若)(?:放|存|寄)[，,]?(?:就|便)(?:放|存|寄)(?:这儿|这里|这)/u.test(q.text)
      && /(?:你(?:要|想|若)(?:取|拿|领)|随时(?:来)?取)[^！？\n]{0,100}我(?:就|便|会)?(?:出来)?(?:给你|还你|交还)/u.test(q.text)
      && !/(?:不(?:代管|保管|寄存|收存)|不出来给你|(?:必须|需要|得先|押金|手续费|才能|才可))/u.test(q.text);
    if(receiptOffer && !hasChangedTerms)events.push({decision:'accepted',quote:q.quote.length<=1000?q.quote:q.text.trim(),index:q.index});
    const directOriginalStorage=allowShort && /你(?:要|想|若)(?:存|寄)[，,]?(?:我|本铺|本店)(?:就|便)?(?:照|按|依)(?:你说的|你方才说的|原条件|原方案)(?:存|寄|保管|收存)/u.test(q.text)
      && !/(?:不|不能|不会|无法)[^，,；;。！？]{0,10}(?:照|按|依)|如果|假如|要是|也许|可能|[？?]/u.test(q.text);
    if(directOriginalStorage && !hasChangedTerms)events.push({decision:'accepted',quote:q.quote.length<=1000?q.quote:q.text.trim(),index:q.index});
    // A character can explicitly assent to each part of the same offer
    // instead of saying a single “我同意”. Require a unique proposal and
    // the fee, paperwork and on-demand return to be spoken together.
    const componentAssent=allowShort && /(?:免费|不收费|不要钱)[，,]?(?:我)?应(?:了|下)?(?:[，,。；;]|$)/u.test(q.text)
      && /(?:不办手续|不加手续|不收手续)[，,]?(?:我)?(?:也)?应(?:了|下)?(?:[，,。；;—]|$)/u.test(q.text)
      && /(?:你)?什么时候(?:来)?取[^。！？；;]{0,12}(?:我)?什么时候(?:递还|归还|交还|还给你)/u.test(q.text)
      && !/(?:不是|并非|不愿|不答应|不同意|不能|无法|如果|假如|要是|也许|可能|[？?])/u.test(q.text);
    if(componentAssent && !hasChangedTerms)events.push({decision:'accepted',quote:q.quote.length<=1000?q.quote:q.text.trim(),index:q.index});
    // A direct affirmative followed by an offer to receive the named item
    // and return it on demand before the same deadline is an explicit response.
    const itemKinds=['丹','信','剑','玉牌','灯'].filter(k=>String(terms).includes(k));
    // An attributed, unconditional invitation to leave the identified item
    // with the custodian and retrieve it at the agreed deadline is an offer,
    // not physical delivery. Require both timing and the stated fee waiver.
    const inviteDeposit=allowShort && itemKinds.length===1
      && new RegExp(`${escape(itemKinds[0])}(?:你)?(?:放|存|寄)(?:在)?我(?:这儿|这里|这)`, 'u').test(q.text)
      && originalTime && new RegExp(`${escape(originalTime)}(?:前|之前|以前)`, 'u').test(q.text)
      && /(?:(?:什么时候|几时)[^。！？；;]{0,20}(?:来)?(?:取|拿|领)[^。！？；;]{0,8}(?:都行|都可以|都可|便是|就行)|随时(?:来)?(?:取|拿|领))/u.test(q.text)
      && /不收(?:钱|费|灵石)|免费|不要钱/u.test(q.text)
      && !/(?:不|没|未|不能|不会|如果|假如|若)[^，,；;。！？]{0,10}(?:放|存|寄)(?:在)?我(?:这儿|这里|这)|(?:取|拿|领)[^。！？；;]{0,8}(?:不行|不能|不可|不可以)|(?:必须|需要|得先|除非|才能|才可)|[？?]/u.test(q.text);
    if(inviteDeposit && !hasChangedTerms)events.push({decision:'accepted',quote:q.quote.length<=1000?q.quote:q.text.trim(),index:q.index});
    const transfer=itemKinds.some(k=>new RegExp(`${escape(k)}(?:交|给)(?:给)?我`,'u').test(q.text));
    const sameDeadline=originalTime && new RegExp(`${escape(originalTime)}(?:前|之前|以前)`,'u').test(q.text);
    const directReceipt=allowShort && /^(?:可以|好|行|成)[。！!]\s*/u.test(q.text.trim()) && transfer && sameDeadline
      && /(?:你)?几时来[，,]?几时(?:取|拿|领)|随时(?:来)?(?:取|拿|领)/u.test(q.text)
      && !/(?:不|别|不要|不能|不会)[^，,；;。！？]{0,12}(?:交给我|给我|保管|代管|收存|寄存)|(?:如果|假如|要是|除非|必须|需要|得先|才可|才能)|[？?]/u.test(q.text);
    if(directReceipt && !hasChangedTerms)events.push({decision:'accepted',quote:q.quote.length<=1000?q.quote:q.text.trim(),index:q.index});
    for(const sentence of q.text.split(/[。！？\n；;]/u)) {
      if(/转述|复述|你说过|你刚才说|(?:他|她|别人|旁人)(?:说|问|答应)|回忆|曾经|昨天|昨日/u.test(sentence))continue;
      const refusals=[...sentence.matchAll(/(?:我|这(?:短存|寄存|暂存|桩事)|这事|这方案|这个提议)[^，,；;。！？]{0,12}(?:拒绝(?=(?:这个|这一|原|此次|这项|这桩|寄存|短存|暂存|提议|条件|方案))|不应|不答应|不同意|不接受|不接|不收(?!(?:(?:你|您|他|她|我|客人)(?:的)?)?(?:任何|一文|一分|一枚|一块|半块)?(?:钱|费用|手续费|保管费|灵石|押金|条子))|不做保|不做|不成)|(?:不应|不答应|不同意|不接受|不接)(?:这桩|这事|这提议|这个方案|短存|寄存)|原(?:话|条件|方案|提议)[^，,；;。！？]{0,8}(?:接不住|接不了|不能接)/gu)];
      const decline=refusals.some(refusal=>{
        if(/[一二两三四五六七八九十\d]+(?:条|类|种|样)(?:[^，,；;。！？]{0,6})不收|收不收|接不接|(?:不|没有|并不|不会|未曾)拒绝/u.test(refusal[0]))return false;
        // In “我不会因为你不答应就改口”, the person who may refuse is
        // the listener, not the speaker. Do not attribute their hypothetical
        // decision to the custodian; a separate actual refusal still counts.
        if(otherRefusal.test(refusal[0]))return false;
        // Failure of a specific action is not a refusal of the proposal.
        // E.g. “不能因为我不在就取不成” promises access, it does not
        // mean that the custodian rejected the deposit.
        if(/(?:取|拿|领|开|办)不成$/u.test(refusal[0]))return false;
        // “那桩事我不接” can refer to a preceding debt or dispute rather
        // than the custody proposal. Only apply when the object is explicit
        // in this very quote and the refusal does not itself name custody.
        const before=sentence.slice(0,refusal.index), after=sentence.slice(refusal.index+refusal[0].length);
        const related=q.text.slice(0,q.text.indexOf(sentence)+refusal.index);
        if(/^我不接$/u.test(refusal[0]) && /(?:那桩事|那件事|这桩事|这件事)$/u.test(before)
          && /因果|旧账|债务|欠债|争议|纠纷|追债|来路/u.test(related.slice(-120))
          && !/^(?:这桩|这件|这份|这项|这枚)?(?:短存|寄存|保管|暂存|丹)/u.test(after))return false;
        // A plural anaphor can refer to two specific surrounding actions,
        // e.g. neither blocking nor introducing visitors. Those actions are
        // not the pending custody proposal; a later explicit refusal remains.
        if(/我(?:都|全)不做$/u.test(refusal[0]) && /(?:这|那)[两二](?:件事|件|项)[，,]?$/u.test(before)
          && /(?:人|访客|来人)[^。！？；;]{0,20}(?:挡|拦)|(?:挡|拦)[^。！？；;]{0,20}(?:人|访客|来人)/u.test(related)
          && /(?:领|引|带)[^。！？；;]{0,20}(?:人|访客|来人)|(?:人|访客|来人)[^。！？；;]{0,20}(?:领|引|带)/u.test(related))return false;
        // Not running a paid storage business is not the same as refusing
        // the player's present unpaid request. Do not suppress a separate
        // explicit refusal later in the same sentence.
        const tail=sentence.slice(refusal.index+refusal[0].length);
        if(/不做$/u.test(refusal[0]) && /^(?:收费|有偿)?(?:寄存|保管|短存|暂存)(?:的)?(?:买卖|生意|交易)/u.test(tail))return false;
        // “我不收……，就不能……” explains a hypothetical consequence,
        // not a present refusal. Other independent refusals remain visible.
        if(/我不收$/u.test(refusal[0]) && /^(?:你|您|客人)?(?:的)?(?:东西|丹|药|物品)[，,]就(?:不|没|无法|不能)/u.test(tail))return false;
        return true;
      });
      const question=q.text.slice(q.text.indexOf(sentence)+sentence.length).trimStart().startsWith('？') || q.text.slice(q.text.indexOf(sentence)+sentence.length).trimStart().startsWith('?');
      const uncertain=/(?:如果|假如|要是|也许|可能|是否|会不会)/u.test(sentence) || /(?:不是|并非|没有|并不是|不算)[^，,；;。！？]{0,8}(?:接不住|接不了|不能接)/u.test(sentence);
      if(decline && !question && !uncertain){events.push({decision:'declined',quote:q.quote.length<=1000?q.quote:sentence.trim(),index:q.index});continue;}
      const restatement=originalTime && replyTime===originalTime && /(?:代管|保管|寄存|收存)/u.test(q.text)
        && !/(?:但是|不过|可是|但)[^。！？；;]{0,16}(?:必须|需要|得|要先|押金|手续|才能|才可|只限)|(?:如果|假如|要是|除非|前提是)[^。！？；;]{0,20}(?:才能|才可|必须|先)/u.test(q.text);
      const briefWithRestatement=allowShort && /^(?:可以|好|行|成)[。！!]\s*/u.test(q.text.trim()) && !!restatement;
      const explicitAccept=/(?:我(?:应了|应下(?:了)?|应承(?:了)?|答应|同意|接受)|(?:条件|方案|约定)(?:我)?(?:应了|应下(?:了)?|应承(?:了)?|答应|同意|接受)|(?:好|可以|行)[，,]?(?:就)?(?:按|依)(?:你|原|方才|先前|刚才|说定)|(?:我|我们|本铺|本店|药铺)(?:免费|替你|代你|替|代|为你|会|将|可以|就|便){0,4}(?:代管|保管|寄存|收存)(?:到|至|一枚|这枚|那枚|丹|，|,|。|$))/u.exec(sentence);
      const namedSelf=allowShort && new RegExp(`^\\s*${escape(counterparty)}(?:就|便)?(?:应下(?:了)?|应承(?:了)?|答应了|同意了|接受了)\\s*$`,'u').test(sentence);
      const acknowledgement=allowShort && /(?:这话|原话|原条件|这桩)(?:我)?认(?:了)?(?:[，,]|$)/u.test(sentence);
      const numberedAssent=allowShort && (/(?:你(?:说的)?|你这|这)[一二两三四五六七八九十\d]+(?:条|项|样)[，,]?(?:我)?(?:都|全)?(?:应了|应下(?:了)?|应承(?:了)?|答应(?:了)?|同意(?:了)?|应(?=$|[，,]))/u.test(sentence)
        || /^\s*(?:(?:这|那|你说的))?[一二两三四五六七八九十\d]+(?:条|项)[，,]?(?:我)?(?:都|全)?应得下(?:了)?(?=$|[，,])/u.test(sentence));
      const accept=!!explicitAccept
        || namedSelf
        || acknowledgement
        // A uniquely attributable “应了” can answer the current proposal.
        // If more speech follows, require a concrete present-tense custody
        // restatement; a recollection or a hypothetical is not consent.
        || (allowShort && /^\s*(?:应了|应下了|答应了)\s*$/u.test(sentence)
          && /^(?:应了|应下了|答应了)(?:[。！!]|$)/u.test(q.text.trim())
          && (/^(?:应了|应下了|答应了)[。！!]?$/u.test(q.text.trim())
            || /(?:放在我这里|存我这里|替你保管|随时来|随时取|还你)/u.test(q.text))
          && !/(?:昨天|昨日|以前|当年|回忆|假如|如果|要是|也许|可能|[？?])/u.test(q.text))
        || (allowShort && /^\s*(?:那就)?定了\s*$/u.test(sentence))
        || numberedAssent
        || (allowShort && /^(?:那)?我(?:就)?(?:照|按|依)(?:你说的|你方才说的|你刚才说的)(?:办|做|来)/u.test(sentence.trim()))
        || (/^\s*(?:就)?依你\s*$/u.test(sentence) && !/(?:^|[。！？；;])\s*(?:就)?依你\s*[？?]/u.test(q.text))
        || (allowShort && /^\s*(?:可以|好|行|成)\s*$/u.test(sentence) && (/^(?:可以|好|行|成)[。！!]?$/u.test(q.text.trim()) || briefWithRestatement));
      const acceptAt=explicitAccept?.index??sentence.search(/依你|可以|好|行|成/u);
      const preceding=sentence.slice(0,Math.max(0,acceptAt)).split(/[，,]/u).at(-1)||'';
      if(accept && !hasChangedTerms && !question && !uncertain && !/(?:不|没|未|不能|尚未|并非|没有|不会|如果|假如|若)[^，,；;。！？]{0,12}$/u.test(preceding))events.push({decision:'accepted',quote:q.quote.length<=1000?q.quote:sentence.trim(),index:q.index});
    }
    previousQuote=q;
  }
  // A clearly attributed nod is an ordinary response to the current offer,
  // but an explicitly declined response later takes precedence.
  const prose=continuityProse(source);const nod=new RegExp(`${escape(counterparty)}(?:听[^。！？\\n]{0,18})?(?:轻轻|微微)?点(?:了点)?头`,'u');
  const nodMatch=prose.match(nod);if(!events.length && nodMatch && !hasChangedTerms)events.push({decision:'accepted',quote:nodMatch[0],index:0});
  events.sort((a,b)=>a.index-b.index);
  const result=events.at(-1);
  const objectFamilies=value=>['丹','信','玉牌','灯','药囊','包裹'].filter(kind=>String(value||'').includes(kind));
  const targetFamilies=objectFamilies(terms);
  const alternative=[...counterpartySelfStoreOffers({content,counterparty,player,actors}),...counterpartySelfPlacementOffers({content,counterparty,player,actors})].filter(offer=>{
    const offered=objectFamilies(offer.terms);return !targetFamilies.length || !offered.length || offered.some(kind=>targetFamilies.includes(kind));
  });
  const alternatives=/保管|代管/u.test(terms) && !/自己(?:放|存|取)|自行存取/u.test(terms)
    ? alternative.slice(0,3).map(offer=>({kind:offer.kind==='self-storage'?'self-storage-alternative':'self-placement-alternative',quote:offer.quote})) : [];
  const observations=[...alternatives,...handlingObservations({content,counterparty,player,actors,terms}),...inspectionObservations({content,counterparty,player,actors,terms}),...disclosureQuestionObservations({content,counterparty,player,actors,terms,allowShort}),...disclosureRefusalObservations({content,counterparty,player,actors,terms,allowShort}),...retrievalObservations({content,counterparty,player,actors}),...retrievalDelegationObservations({content,counterparty,player,actors,terms}),...(/随时.{0,6}(?:取|领|拿)/u.test(terms)?[...availabilityAlternatives({content,counterparty,player,actors}),...pickupAccessObservations({content,counterparty,player,actors})]:[])];
  if(observations.length && (!result || result.decision==='accepted' || result.decision==='unresolved')){
    const assent=events.findLast(e=>e.decision==='accepted');
    return {decision:'uncertain',quote:assent?.quote || observations[0].quote,observations};
  }
  return result && result.decision!=='unresolved'?{decision:result.decision,quote:result.quote,...(observations.length?{observations}: {})}:null;
}
