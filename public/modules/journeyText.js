// Remove presentation-only greetings from the narrative copy, never from the card.
export function narrativeGreeting(value = '') {
  const raw = String(value).trim();
  if (!/<(?:!doctype|html|head|script|style|svg)\b|^```html/i.test(raw)) return raw;
  return raw.replace(/```html[\s\S]*?(?:```|$)/gi, '')
    .replace(/<(html|script|style|head|svg)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '')
    .replace(/<[^>]*>/g, '').trim();
}

export function cleanJourneyOpening(value) {
  if (!/^\[ 开局设定[：:]/.test(value)) return value;
  const lines = value.replace(/\[ 指定开局切入点 \]\n([\s\S]*?)(?=\n\n(?:（系统指令：|\[ )|$)/, (_, greeting) => {
    const text = narrativeGreeting(greeting);
    return text ? '[ 指定开局切入点 ]\n' + text : '';
  }).split('\n');
  const contaminated = lines.some(line => /^\*\*当前身份\*\*：系统指令/.test(line));
  return lines.filter(line => {
    if (/^题眼：.*(?:≥|不少于)\d+字/.test(line)) return false;
    if (/^\*\*[^*]+\*\*：(?:以?系统指令[：:]|```html|<html|@import)/i.test(line)) return false;
    if (contaminated && /^\*\*(姓名 \/ 称谓|性格与底线)\*\*：/.test(line)) {
      return !line.includes('；') && !line.includes('《');
    }
    return true;
  }).join('\n');
}
