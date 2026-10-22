import { mentionedItemNames } from './itemReferences.js';
// Evidence spans remain verbatim source. A completed release can bridge adjacent
// sentences, but a destination above a surface or a plan alone cannot move items.
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const trim = value => value.replace(/^[*\s]+|[*\s]+$/gu, '').trim();
export function itemMovementClauses(prose, content, actors = [], items = []) {
  const subject = actors.length ? new RegExp(`(?=(?:${actors.map(escape).join('|')})(?:把|将))`, 'u') : null;
  const sentences = prose.split(/[。！？\n]/u).map(trim).filter(Boolean);
  return sentences.flatMap((sentence, index) => {
    // The first span retains the subject; a later 把/将 clause may refer to a
    // different object. Its prefix remains available to the discourse resolver.
    const segments = (subject ? sentence.split(subject) : [sentence])
      .flatMap(row => row.split(/[，,；;](?=(?:这时|随后|然后|接着)?(?:她|他)?(?:才)?(?:把|将))/u));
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
