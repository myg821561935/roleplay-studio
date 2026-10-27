import { continuityProse } from './sceneContinuity.js';
import { initialItemLedger } from '../simulation/groundedLedger.js';
import { woodenContainerIn, containersEquivalent } from '../simulation/itemReferences.js';

const escape = value => String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const unique = values => [...new Set(values.filter(Boolean))];
const locationKind = value => {
  const text = String(value || '');
  if (/抽屉|药屉|木屉/u.test(text)) return 'drawer';
  if (/药柜|矮柜|木柜|柜子|柜门|柜内|柜里|柜格|药格/u.test(text)) return 'cabinet';
  if (/柜台|台面|桌面|桌上/u.test(text)) return 'surface';
  return '';
};
const sourceWords = '药柜|矮柜|木柜|柜子|柜内|柜里|柜格|药格|抽屉|药屉|木屉|柜台|台面|桌面|桌上';
const objectPrefix = '(?:这只|那只|这口|那口|一只|整只|整个|这封|那封|一封|这枚|那枚|一枚|这|那)?';
const action = '(?:取|拿|端|搬)(?:了)?(?:出来了|出来|出了|出|起来|起)';

// Item lots do not carry container IDs. A repeated container name or an
// unspecified location must not be treated as a unique, certain object.
function knownContainers(memory) {
  const items = initialItemLedger(memory);
  const names = unique(items.map(item => item.container));
  return names.flatMap(name => {
    const inContainer = items.filter(item => item.container === name);
    if (inContainer.length !== 1) return [];
    const item = inContainer[0], kind = locationKind(item.location);
    if (!kind || item.holder) return [];
    return [{ name, item: item.name, location: item.location, kind, type: 'container' }];
  });
}
function knownLooseItems(memory) {
  const items = initialItemLedger(memory);
  return unique(items.map(item => item.name)).flatMap(name => {
    const lots = items.filter(item => item.name === name);
    if (lots.length !== 1) return [];
    const item = lots[0], kind = locationKind(item.location);
    if (item.container || item.holder || item.quantity !== 1 || !kind) return [];
    return [{ name, location: item.location, kind, type: 'item' }];
  });
}
const objectPattern = box => box.type === 'container' ? `(?:${escape(box.name)}|匣子)` : escape(box.name);

function mentionedContainers(sentence, candidates) {
  const explicit = candidates.filter(box => sentence.includes(box.name));
  if (explicit.length) return explicit;
  const boxes = candidates.filter(box=>box.type==='container');
  return boxes.length === 1 && /(?:匣子|那匣|这匣)/u.test(sentence) ? boxes : [];
}

function sourceIn(sentence, box) {
  const name = objectPattern(box);
  const source = `(${sourceWords})`;
  const patterns = [
    new RegExp(`从${source}(?:里|中|内|上)?(?:把|将)${objectPrefix}${name}${action}`, 'u'),
    new RegExp(`从${source}(?:里|中|内|上)?${action}${objectPrefix}${name}`, 'u'),
    new RegExp(`(?:把|将)${objectPrefix}${name}从${source}(?:里|中|内|上)?${action}`, 'u')
  ];
  for (const pattern of patterns) {
    const match = sentence.match(pattern);
    if (match) return { location: match[1], at: match.index, match: match[0] };
  }
  return null;
}

function sourceByContext(sentence, previous, box) {
  const object = objectPattern(box);
  if (!/(?:伸手|探手|手)(?:伸)?(?:进|入)(?:去|其中|里面)/u.test(sentence)
    || !new RegExp(`(?:把|将)${objectPrefix}${object}${action}`, 'u').test(sentence)) return null;
  if (/柜台(?:的)?柜门/u.test(previous)) return null;
  const possible = [...previous.matchAll(/药柜|矮柜|木柜|柜门|柜子|柜内|柜里|抽屉|药屉|木屉/gu)];
  if (!possible.length || unique(possible.map(x => locationKind(x[0]))).length !== 1) return null;
  return { location: possible.at(-1)[0], at: sentence.search(/(?:伸手|探手|手)(?:伸)?(?:进|入)/u), match: sentence };
}

function placement(sentence, box) {
  const name = objectPattern(box);
  const match = sentence.match(new RegExp(`(?:把|将)${objectPrefix}${name}(?:放|搁|收|摆|搬|移)(?:了)?(?:回|到|在|进|入|上)(?:了)?(?:那只|这只|那个|这个|那|这)?(${sourceWords})`, 'u'));
  return match ? { location: match[1], kind: locationKind(match[1]), at: match.index } : null;
}

// Only a bounded physical narrative claim can contradict a tracked location.
// A quoted recollection, condition, negation, or ambiguous container is not an
// event. Work on a local observation state; never alter the canonical ledger.
export function inspectContainerLocationHistory(content, memory = {}, userMessage = '') {
  const candidates = [...knownContainers(memory), ...knownLooseItems(memory)];
  if (!candidates.length) return [];
  const lines = continuityProse(content).split(/[。！？\n]/u)
    .flatMap(s => s.split(/[，,；;](?=(?:随后|然后|接着|但是|不过))/u))
    .map(s => s.replace(/^[*\s]+|[*\s]+$/gu, '').trim()).filter(Boolean);
  const userLines = continuityProse(userMessage).split(/[。！？\n]/u).map(s => s.trim()).filter(Boolean);
  const location = new Map(candidates.map(box => [box.name, { kind: box.kind, label: box.location, uncertain: false }]));
  const issues = [];

  const observePlacement = sentence => {
    if (/如果|假如|要是|准备|打算|可能|也许|假设|回忆|想起|曾经|昨天|尚未|还没|没有|并未|不要|别/u.test(sentence)) return;
    for (const box of mentionedContainers(sentence, candidates)) {
      const placed = placement(sentence, box);
      if (placed?.kind) location.set(box.name, { kind: placed.kind, label: placed.location, uncertain: false });
    }
  };
  // An explicit player-authored move can precede the reply. Requests and
  // unbound subjects do not prove that the move occurred.
  const player = String(memory?.worldState?.protagonist?.name || '');
  for (const sentence of userLines) {
    if ((player && (sentence.startsWith(`${player}把`) || sentence.startsWith(`${player}将`))) || /^我(?:把|将)/u.test(sentence)) observePlacement(sentence);
  }

  let previous = '';
  for (const sentence of lines) {
    const boxes = mentionedContainers(sentence, candidates);
    for (const box of boxes) {
      if (/另一只|另一口|另一个|另一封|另一枚|新(?:的)?(?:木匣|铁匣|匣子)|空(?:的)?(?:木匣|铁匣|匣子)/u.test(sentence)) continue;
      if (/如果|假如|要是|准备|打算|可能|也许|假设|回忆|想起|曾经|昨天|倘若/u.test(sentence)
        || /(?:说|提起|讲述|称)(?:她|他|自己|那|这)?(?:曾|过去|之前|此前)/u.test(sentence)) continue;
      const source = sourceIn(sentence, box) || sourceByContext(sentence, previous, box);
      const denied = /(?:尚未|还没|没有|并未|未曾|不曾|不要|别|没|不)(?:再|直接)?[^，,；;。]{0,20}(?:取|拿|端|搬)/u.test(sentence);
      const placed = placement(sentence, box);
      // A completed placement earlier in this same sentence is a legitimate
      // state change; do not compare the next source against the old turn.
      if (source && placed && placed.at < source.at && !denied) {
        location.set(box.name, { kind: placed.kind, label: placed.location, uncertain: false });
      }
      const state = location.get(box.name);
      if (source && !denied && state && !state.uncertain) {
        const from = locationKind(source.location);
        if (from && from !== state.kind) issues.push({
          kind: box.type==='container'?'container-source-conflict':'item-source-conflict',
          evidence: `已记录${box.name}在${state.label}，正文却从${source.location}取出同一${box.type==='container'?'只':'件'}${box.name}；除非本轮先写明它确实移回该处，否则保持已发生的位置。`
        });
      }
      // If the object is moved without a recognized destination, its current
      // position becomes uncertain rather than freezing an obsolete location.
      if (source && !denied && (!placed || placed.at < source.at)) {
        location.set(box.name, { ...state, uncertain: true });
      }
      else if (placed && !denied) location.set(box.name, { kind: placed.kind, label: placed.location, uncertain: false });
      else if (!denied && new RegExp(`(?:把|将)${objectPrefix}${objectPattern(box)}(?:取|拿|端|搬|移|收|放)`, 'u').test(sentence)) {
        location.set(box.name, { ...state, uncertain: true });
      }
    }
    previous = sentence;
  }
  return issues.slice(0, 3);
}

export function renderContainerLocationHistory(memory = {}) {
  const objects = [...knownContainers(memory), ...knownLooseItems(memory)];
  if (!objects.length) return '';
  return `已确定容器与物品的当前空间事实：${objects.map(object => `${object.name}在${object.location}${object.type==='container'?`（内有${object.item}）`:''}`).join('；')}。描写再次取用时从当前所在处开始；若先移动到其他位置，应按顺序写出实际发生的移动。人物若需要说明物品现在没再移动，应说清是放好之后保持原位，不能无缘由否认正文刚写出的移动；有意欺瞒或角色认知受限时保留人物视角。`;
}

// A current placement is not proof that an object has never moved. Only check
// a unique tracked container and an explicit completed motion in the prose
// before a quotation. Temporal qualification and an indicated lie are left to
// the story, not forced into an omniscient character's speech.
export function inspectMovementDialogue(content, memory = {}, userMessage = '') {
  const source=String(content||''), user=String(userMessage?.content??userMessage??'');
  if (/(?:说谎|撒谎|欺骗|骗过|故意隐瞒)/u.test(user)) return [];
  const containers=knownContainers(memory).filter(x=>x.type==='container');
  if (containers.length!==1) return [];
  const box=containers[0];
  for (const q of source.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)) {
    const quote=q[1]||q[2]||q[3], prefix=source.slice(0,q.index);
    if (/(?:说谎|撒谎|骗(?:他|她|你|人)|故意隐瞒|谎称|不知情|不知道|误以为)/u.test(prefix.slice(-120))) continue;
    if (/(?:放好|放下|搬好|搬到|挪到|移到|落稳|到台上|此后|之后|以后|以来)[^。！？]{0,12}(?:没|没有|未|不曾)(?:再|又)?(?:挪|动|移动|搬)/u.test(quote)) continue;
    const collective=/(?:匣|盒)[^。！？]{0,35}[。；;][^。！？]{0,8}(?:这|那)(?:几|两|三|四|\d)样(?:东西)?(?:一样|全都|都)?(?:没|没有|未曾|不曾)(?:挪|动|移动|搬)/u.test(quote);
    const explicit=/(?:刚才|方才|之前|一直)(?:我|她|他|你)?[^。！？]{0,12}(?:没|没有|未曾|不曾)(?:挪|动|移动|搬)(?:过|了)?[^。！？]{0,10}(?:匣|盒)/u.test(quote)
      || /(?:我|她|他|你)?(?:从未|从没)(?:挪|动|移动|搬)(?:过|了)?[^。！？]{0,10}(?:匣|盒)/u.test(quote)
      || /(?:匣|盒)[^。！？]{0,8}(?:刚才|方才|之前|从未|从没|一直)[^。！？]{0,8}(?:没|没有|未曾|不曾)(?:挪|动|移动|搬)/u.test(quote);
    if (!collective && !explicit) continue;
    const prose=continuityProse(prefix);
    const sentences=prose.split(/[。！？\n]/u).map(x=>x.trim()).filter(Boolean);
    const moved=sentences.some(sentence=>{
      if (/(?:如果|假如|要是|打算|准备|尚未|还没|没有|并未|不要|不曾|未曾)/u.test(sentence)) return false;
      const found=woodenContainerIn(sentence), same=sentence.includes(box.name) || (found && containersEquivalent(found,box.name)) || (containers.length===1 && /匣子/u.test(sentence));
      return same && /(?:搬|挪|移|端|推)(?:起来|起|到|至|了|过|开|出|回)|(?:从[^，。]{1,20})(?:搬|挪|移|端|推)|(?:把|将)[^。]{0,45}(?:搬|挪|移|端|推)[^。]{0,30}(?:放在|搁在|放到|落在)/u.test(sentence);
    });
    if (moved) return [{kind:'movement-history-denial',evidence:`本轮正文已明确移动${box.name}，后面的对白却称涉及它的东西没有挪动。若本意是放好之后未再移动，请说清时间范围；不要否认刚发生的动作，也不要把人物的有意欺瞒改成全知事实。`}];
  }
  return [];
}
