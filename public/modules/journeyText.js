// Remove presentation-only and MVU/HUD markup from narrative greeting copies, never from the card.
export function narrativeGreeting(value = '') {
  let text = String(value).trim();
  if (/<(?:!doctype|html|head|script|style|svg)\b|^```html/i.test(text)) {
    text = text.replace(/```html[\s\S]*?(?:```|$)/gi, '')
      .replace(/<(html|script|style|head|svg)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '')
      .replace(/<[^>]*>/g, '').trim();
  }
  return text
    .replace(/```(?:ya?ml|json|xml|toml)\b[\s\S]*?(?:```|$)/gi, '')
    .replace(/<UpdateVariable\b[^>]*>[\s\S]*?(?:<\/UpdateVariable>|$)/gi, '')
    .replace(/<initvar\b[^>]*>[\s\S]*?(?:<\/initvar>|$)/gi, '')
    .replace(/<sns_gallery\b[^>]*>[\s\S]*?(?:<\/sns_gallery>|$)/gi, '')
    .replace(/<StatusPlaceHolderImpl\b[^>]*\/?>/gi, '')
    .replace(/<([a-z0-9_]+_(?:time|status|panel|hud))\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag, inner) => `\n${inner.trim()}\n`)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function cleanJourneyOpening(value) {
  if (!/^\[ 开局设定[：:]/.test(value)) return value;
  const lines = value.replace(/\[ 指定开局切入点 \]\n([\s\S]*?)(?=\n\n(?:（系统指令：|\[ )|$)/, (_, greeting) => {
    const text = narrativeGreeting(greeting);
    return text ? '[ 指定开局切入点 ]\n' + text : '';
  }).split('\n');
  const contaminated = lines.some(line => /^\*\*当前身份\*\*：系统指令/.test(line));
  return lines.filter(line => {
    if (/(?:当前处境与立场变化[，,]?\s*)?[≥>=]{1,2}\s*\d+\s*字|不少于\d+字/.test(line)) return false;
    if (/^\*\*[^*]+\*\*：(?:以?系统指令[：:]|```html|<html|@import)/i.test(line)) return false;
    if (/NPC情绪稳定规则|必须使用[\s\S]{0,40}词汇/.test(line)) return false;
    if (contaminated && /^\*\*(姓名 \/ 称谓|性格与底线)\*\*：/.test(line)) {
      return !line.includes('；') && !line.includes('《');
    }
    return true;
  }).join('\n');
}
