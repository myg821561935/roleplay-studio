import { continuityProse } from '../agent/sceneContinuity.js';

const escape=value=>String(value||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

// Only explicit, attributable agreement/refusal is evidence. A bare mention,
// speculation, quotation of another person's words, or an unknown speaker is
// deliberately left unresolved. Results are derived from saved prose, so they
// can be reconstructed when the action history is replayed.
export function counterpartyResponse({content='',counterparty='',player='',actors=[]}={}) {
  if(!counterparty)return null;
  const source=String(content||''),people=[...new Set([counterparty,player,...actors].filter(Boolean))];
  const names=people.map(escape).join('|');
  const subject=new RegExp(`(?:^|[。！？\\n，,；;*])\\s*(${names})([^。！？\\n，,；;*]*)`,'gu');
  const events=[];
  for(const q of source.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)) {
    const text=q[1]||q[2]||q[3],prior=continuityProse(source.slice(0,q.index));
    const hits=[...prior.matchAll(subject)].filter(x=>x[2].trim() && !/^\s*(?:的(?!声音)|手里|身上|面前)/u.test(x[2]));
    const last=hits.at(-1);if(!last || last[1]!==counterparty)continue;
    const tail=prior.slice(last.index+last[0].length);
    if(/(?:客人|伙计|店员|少年|少女|陌生人|路人|另一人)[^。！？\n，,；;*]{0,20}(?:说|道|问|开口|出声)/u.test(tail))continue;
    for(const sentence of text.split(/[。！？\n；;]/u)) {
      if(/转述|复述|你说过|你刚才说|(?:他|她|别人|旁人)(?:说|问|答应)|回忆|曾经|昨天|昨日/u.test(sentence))continue;
      const decline=/(?:我|这(?:短存|寄存|暂存|桩事)|这事|这方案|这个提议)[^，,；;。！？]{0,12}(?:不应|不答应|不同意|不接受|不接|不收(?!钱|费用|手续费|保管费|灵石|押金|条子)|不做保|不做|不成)|(?:不应|不答应|不同意|不接受|不接)(?:这桩|这事|这提议|这个方案|短存|寄存)/u.test(sentence);
      if(decline){events.push({decision:'declined',quote:q[0].length<=1000?q[0]:sentence.trim(),index:q.index});continue;}
      const accept=/(?:我(?:应了|答应|同意|接受)|(?:条件|方案|约定)(?:我)?(?:应了|答应|同意|接受)|(?:好|可以|行)[，,]?(?:就)?(?:按|依)(?:你|原|方才|先前|刚才|说定)|(?:我|我们|本铺|本店|药铺)(?:免费|替你|代你|替|代|为你|会|将|可以|就|便){0,4}(?:代管|保管|寄存|收存)(?:到|至|一枚|这枚|那枚|丹|，|,|。|$))/u.test(sentence);
      if(accept && !/(?:不|没|未|不能|尚未|并非|没有|不会|如果|假如|若)[^，,；;。！？]{0,12}(?:应|答应|同意|接受|代管|保管|寄存|收存)/u.test(sentence))events.push({decision:'accepted',quote:q[0].length<=1000?q[0]:sentence.trim(),index:q.index});
    }
  }
  // A clearly attributed nod is an ordinary response to the current offer,
  // but an explicitly declined response later takes precedence.
  const prose=continuityProse(source);const nod=new RegExp(`${escape(counterparty)}(?:听[^。！？\\n]{0,18})?(?:轻轻|微微)?点(?:了点)?头`,'u');
  const nodMatch=prose.match(nod);if(!events.length && nodMatch)events.push({decision:'accepted',quote:nodMatch[0],index:0});
  events.sort((a,b)=>a.index-b.index);
  const result=events.at(-1);return result?{decision:result.decision,quote:result.quote}:null;
}
