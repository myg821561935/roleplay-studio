import { resolveActingPerson } from './actorReferences.js';

const escape = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A possessive body part, gaze or garment is the grammatical subject, even
// when its owner's name is at the beginning of the sentence.
export function hasPersonMovementSubject(quote, actor) {
  const subject = String(quote).trim().replace(/^[*\s]+/u, '')
    .replace(new RegExp(`^(?:${escape(actor)}|她|他|前者|后者)(?:的)?`, 'u'), '');
  return !/^(?:左手|右手|双手|两只手|手指|指尖|手掌|手背|手腕|手臂|手|胳膊|掌心|目光|视线|眼神|衣袖|袖口|袖摆|裙摆|衣角|脚尖)(?:的|从|向|往|慢慢|缓缓|已经|终于|才|也|仍|还|离|移|收|退|回|放|抬|没|不|在|落|伸|停|出)/u.test(subject);
}

// Record completed, attributable room changes. A bare curtain does not name a
// destination unless the same nearby passage explicitly establishes the back
// room; plans, denials and ambiguous speakers remain unresolved.
export function actorRoomEvents({content='',actors=[]}={}) {
  const source=String(content).replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu,m=>' '.repeat(m.length));
  const events=[];
  for(const raw of source.matchAll(/[^。！？\n]+/gu))for(const part of raw[0].matchAll(/[^，,；;]+/gu)) {
    const quote=part[0].trim().replace(/^[*\s]+|[*\s]+$/gu,'');if(!quote)continue;
    const motion=quote.match(/(?:走进|走入|进入|步入|走回|回到|返回)(?:了)?(前堂|后堂|内堂|外堂|前厅|后厅|里间|外间|内室)|(?:掀|撩|挑)(?:开)?帘(?:子)?(?:走|迈|跨)?(?:了)?进去/u);
    if(!motion)continue;
    if(/如果|假如|要是|若是/u.test(raw[0].slice(0,part.index)))continue;
    const before=quote.slice(0,motion.index);
    if(/(?:没有|尚未|还没|并未|不曾|未曾|不会|不要|打算|准备|计划|想要|正要|如果|假如|要是|没|不)[^，,；;。！？]{0,24}$/u.test(before))continue;
    const absolute=raw.index+part.index+part[0].indexOf(quote);
    let room=motion[1]||'';
    if(!room){const prior=source.slice(Math.max(0,absolute-240),absolute);if(/后堂[^\n]{0,120}(?:帘|帘子)[^\n]{0,100}$/u.test(prior))room='后堂';}
    if(!room)continue;
    const actor=resolveActingPerson({content:source,quote,actors});
    if(actor && hasPersonMovementSubject(quote,actor))events.push({actor,room,quote,index:absolute});
  }
  return events;
}

// Only physical departure by a resolved person counts. Callers provide prose
// with dialogue/control blocks removed, and reuse this for guard and state.
export function actorDepartureEvents({content='', quote=content, actors=[]}={}) {
  const events=[];
  for (const sentence of String(quote).split(/[。！？\n]/u)) for (const raw of sentence.split(/[，,；;]/u)) {
    const clause=raw.trim().replace(/^[*\s]+|[*\s]+$/gu,'');
    if (!clause || /如果|假如|要是|若是|准备|打算|将要|想要|正要|即将|回忆|昨日|昨天|曾经|也许|可能|目送|看着|望着|等人/u.test(clause)) continue;
    const movement=clause.match(/离开(?:了)?|离去(?:了)?|走远(?:了)?|走后|外出|出(?:了)?门|退场|不在场|消失在|没入|侧身出去|走出去|掀帘出去|(?:跨出|迈出|踏出|出了|走出)(?:门槛|门外|药铺|店门|屋门|房门)|去了.{0,12}(?:街|市|城|镇)/u);
    if (!movement || /(?:没有|并未|尚未|未曾|不曾|不会|不要|还没|并非|不是|并不|没|不|未)(?:已经|立即|再|要|打算|准备|真要)?$/u.test(clause.slice(0,movement.index))) continue;
    if (/^的(?:方向|身影|地方|背影)/u.test(clause.slice(movement.index+movement[0].length))) continue;
    // Leaving a handhold/counter is movement inside the scene, not an exit.
    if (/^离开/u.test(movement[0]) && /^(?:柜台|台面|桌边|桌旁|抽屉|掌心|手中|手里|身旁|身边|面前)/u.test(clause.slice(movement.index+movement[0].length))) continue;
    const actor=resolveActingPerson({content,quote:clause,actors})
      || (/^(?:脚步|人整个|侧身出去|掀帘出去)/u.test(clause)?resolveActingPerson({content,quote:sentence.trim(),actors}):'');
    if (actor && hasPersonMovementSubject(clause,actor)) events.push({actor,evidence:clause});
  }
  return events;
}
