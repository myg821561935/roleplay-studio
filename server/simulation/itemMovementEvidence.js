import { mentionedItemNames } from './itemReferences.js';
// Evidence spans remain verbatim source. A completed release can bridge adjacent
// sentences, but a destination above a surface or a plan alone cannot move items.
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const trim = value => value.replace(/^[*\s]+|[*\s]+$/gu, '').trim();
const tentativeAction = value => {
  const clause=String(value).split(/而是|但是|但却/u).at(-1);
  return /(?:准备|打算|计划|试图|尝试|想|希望|欲|将要|将会|即将|正要|尚未|并未|还没|没有|未能|不能|无法|不会|不曾|未曾|不要|别)(?:[^，,；;。！？]{0,32})$/u.test(clause)
    || /(?:不|没|未)(?:再|先|能|想|去|直接|立即|轻轻|稳稳|地|把它|把丹|将它|将丹){0,5}\s*$/u.test(clause);
};

// Require an actual take-out followed by an affirmed placement in the same
// actor's hand. The aspect particle in “托在了自己掌心里” does not alter the
// completed action, whereas a planned or denied hand placement cannot prove it.
export function takenIntoActorHand(quote, actor = '', actors = []) {
  const extraction = [...String(quote).matchAll(/(?:取出|拿出)(?:来|了)?/gu)].at(-1);
  if (!extraction) return false;
  const after = String(quote).slice(extraction.index + extraction[0].length);
  const owner = actor ? `(?:自己(?:的)?|本人(?:的)?|${escape(actor)}(?:的)?)?` : '(?:自己(?:的)?|本人(?:的)?)?';
  const target = new RegExp(`(?:`+
    `(?:拿在|握在|托在|捧在|放在|托到|放到)(?:了|着)?${owner}(?:掌心|掌中|手心|手中|手里|手上)(?:里|中|上)?|`+
    `(?:托在|捧在|握在)(?:了|着)?(?:两掌|双掌|两手|双手)(?:之间|中间)|`+
    `(?:托住|捧住|握住)(?:了)?(?:它|这枚丹|那枚丹)?(?=$|[，,；;。！？])`+
    `)`, 'gu');
  for (const match of after.matchAll(target)) {
    const prefix=after.slice(0,match.index).split(/[，,；;]/u).at(-1);
    if (tentativeAction(prefix) || /(?:要|拒绝)(?:再|先|直接|立即|轻轻|稳稳|地|去|把它|把丹|将它|将丹){0,5}\s*$/u.test(prefix)) continue;
    if (actors.some(name=>name && name!==actor && prefix.includes(name)) || /(?:少年|少女|伙计|店员|顾客|路人|陌生人|汉子|男子|女子|妇人)(?:随后|然后|再|又)?\s*$/u.test(prefix)) continue;
    const suffix=after.slice(match.index+match[0].length);
    // A later explicit action can supersede an intermediate hand placement.
    const later=[...suffix.matchAll(/放在|放到|放回|放进|塞进|收进|递给|交给|交还|还给|落在|搁在|放下/gu)];
    if(later.some(move=>!tentativeAction(suffix.slice(0,move.index).split(/[，,；;]/u).at(-1)))) continue;
    return true;
  }
  return false;
}

// Player-authored compound commands need object boundaries before resolving a
// destination. Keep continuations (取回，收进随身袋) together and keep a leading
// condition attached to its entire dependent sentence. All spans stay verbatim.
export function playerItemClauses(content, items = [], actors = []) {
  return String(content).split(/[。！？\n；;]/u).flatMap(sentence => {
    if (/如果|假如|要是/u.test(sentence)) return [trim(sentence)];
    const pieces = sentence.split(/[，,]/u), groups = [];
    let offset = 0, start = 0;
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i], next = trim(piece);
      const object = mentionedItemNames({items, content: next}).length > 0;
      const subject = actors.some(name => next.startsWith(name)) || /^(?:我|她|他)(?:把|将|不|没|暂|仍)/u.test(next);
      if (i && (object || subject || /^(?:请|麻烦)/u.test(next))) {
        groups.push(trim(sentence.slice(start, offset - 1))); start = offset;
      }
      offset += piece.length + 1;
    }
    groups.push(trim(sentence.slice(start)));
    return groups;
  }).filter(Boolean);
}

export function inheritsPlayerItemSubject(quote, content, items, actors, player) {
  if (!/^(?:再|随后|然后|接着|而是)?(?:把|将|取回|拿回|收回|拿起)/u.test(quote)) return false;
  let subject = '';
  for (const row of playerItemClauses(content, items, actors)) {
    if (row === quote) return subject === player;
    const explicit = actors.find(name => row.startsWith(name));
    if (explicit) subject = explicit;
    else if (/^我(?:把|将|取回|拿回|收回|拿起)/u.test(row)) subject = player;
    else if (!/^(?:再|随后|然后|接着|而是)?(?:把|将|取回|拿回|收回|拿起)/u.test(row)) subject = '';
  }
  return false;
}
export function itemMovementClauses(prose, content, actors = [], items = []) {
  const subject = actors.length ? new RegExp(`(?=(?:${actors.map(escape).join('|')})(?:把|将))`, 'u') : null;
  const sentences = prose.split(/[。！？\n]/u).map(trim).filter(Boolean);
  return sentences.flatMap((sentence, index) => {
    // The first span retains the subject; a later 把/将 clause may refer to a
    // different object. Its prefix remains available to the discourse resolver.
    const segments = (subject ? sentence.split(subject) : [sentence])
      .flatMap(row => row.split(/[，,；;](?=(?:这时|随后|然后|接着|又|再)?(?:她|他)?(?:才|又|再|只)?(?:把|将))/u))
      // A later plan or denial is not evidence for another physical movement.
      // Keep the affirmed preceding source span without inventing punctuation.
      .flatMap(row => row.split(/[，,；;](?=(?:但|却|随后|然后|她|他){0,2}(?:打算|准备|计划|想|希望|欲|试图|尝试|将要|未能|尚未|还没|并未|没有|不会|暂不))/u))
      .flatMap(row => row.split(/后(?=(?:她|他)?(?:打算|准备|计划|想|希望|欲|试图|尝试|将要|未能|尚未|还没|并未|没有|不会|暂不))/u));
    const previous = sentences[index - 1] || '';
    const beforeNames=mentionedItemNames({items,content:previous}), afterNames=mentionedItemNames({items,content:sentence.split(/[，,；;]/u)[0]});
    if (beforeNames.length===1 && afterNames.length===1 && beforeNames[0]===afterNames[0]
      && !/(?:没有|并未|尚未|还没|不|未)(?:松手|松开手指)/u.test(previous)
      && /^(?:[^，,；;]{1,16})落在/u.test(sentence)
      && /(?:提出来|取出来|拿出来|移到|提到)/u.test(previous) && /(?:松手|松开手指)/u.test(previous)
      && /(?:柜台|柜面|台面|桌面)[^，,；;。]{0,10}(?:垫布|软布|托盘)/u.test(previous)) {
      const start = content.indexOf(previous), end = content.indexOf(sentence, start + previous.length);
      if (start >= 0 && end >= 0 && /^[*\s。]*$/u.test(content.slice(start + previous.length, end))) {
        // Replaces only the landing span. The entire source, including the
        // actor, item, release and landing, is checked again by the arbiter.
        return [content.slice(start, end + sentence.length)];
      }
    }
    return segments.map(trim).filter(Boolean);
  });
}

export function resolvedSurface(quote, destination) {
  const surface = destination.match(/^(垫布|软布|托盘)$/u)?.[1];
  if (!surface) return destination;
  const anchor = quote.match(new RegExp(`(?:柜台|柜面|台面|桌面)(?:上|上的)?(?:那块|这块|一块|的)?${surface}`, 'u'));
  return anchor?.[0] || destination;
}
