import { resolveActorReference } from './actorReferences.js';
import { resolveDomainLexicon } from './domainLexicon.js';
// Referential resolution operates on existing item lots, never on invented assets.
// Names, custody and locations narrow candidates before pronouns are considered.
const list = value => Array.isArray(value) ? value : [];
const text = value => String(value || '');
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const kinds = [ ['丹', /丹(?:药)?|药丸/u], ['信', /(?<!相|自|确|深|坚)信(?!用|任|息|心|号|仰|念)|信封|(?:那|这)(?:一)?封/u], ['剑', /剑/u], ['灯', /灯/u], ['玉牌', /玉牌/u] ];
const physicalContext = value => text(value).replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu,'');
// Material must be explicit: a bare 匣/盒, a ceramic box or an iron box
// does not prove that it is the wooden container the player requested.
const woodBoxPattern = /(?:杉木|樟木|松木|檀木|楠木|榆木|桐木|柏木|槐木|柳木|桃木|梨木|枣木|木)(?:制|质)?(?:小|方|长)?(?:木)?(?:匣|盒)(?:子)?/u;
export function woodenContainerIn(value) { return text(value).match(woodBoxPattern)?.[0] || ''; }
export function containersEquivalent(a,b) {
  const left=text(a).trim(),right=text(b).trim();
  if (!left || !right) return false;
  if (left===right) return true;
  const x=woodenContainerIn(left),y=woodenContainerIn(right);
  if (!x || !y || x!==left || y!==right) return false;
  const material=value=>value.match(/^(杉木|樟木|松木|檀木|楠木|榆木|桐木|柏木|槐木|柳木|桃木|梨木|枣木)/u)?.[0] || '';
  const first=material(x),second=material(y);
  return !first || !second || first===second;
}
const locationKey = value => text(value).replace(/木匣|铁匣/g,'匣').replace(/柜台|柜面|台面/g,'柜台').replace(/正中|里面|之中|内|中|上|里/g,'');

// Discussion can refer to an item without moving it. Unlike physical custody
// resolution, answering a question must not require the speaker to hold it.
export function mentionedItemNames({ items = [], content = '', question = '', memory = null } = {}) {
  const lexicon = resolveDomainLexicon(memory);
  const names = new Set(items.filter(item => text(content).includes(item.name)).map(item => item.name));
  for (const kindEntry of lexicon.itemKinds) {
    const suffix = kindEntry.suffix;
    const pattern = kindEntry.pattern;
    if (!pattern.test(text(content))) continue;
    const candidates = [...new Set(items.filter(item => item.name.endsWith(suffix)).map(item => item.name))];
    if (candidates.length === 1) names.add(candidates[0]);
  }
  if (question) {
    // 核对时允许直呼唯一的物名后缀。只用作答复覆盖检查，不能授权移动或交接。
    const distinctNames = [...new Set(items.map(item => item.name).filter(Boolean))];
    for (const [, noun] of text(content).matchAll(/(?:^|[\s，,。！？：:「『“*]|[这那][一]?[柄面支把只个])([扇镜簪梳笛碗杯盘瓶盒匣])子(?=[，,。！？：:\s]|(?:还|仍|一直|就|正|此刻|现在)?(?:在|归|放|搁|留|由|属|没动|未动))/gu)) {
      const candidates = distinctNames.filter(name => name.endsWith(noun) || name.endsWith(noun + '子'));
      if (candidates.length === 1 && question.includes(candidates[0])) names.add(candidates[0]);
    }
    for (const name of distinctNames) {
      if (names.has(name) || !question.includes(name) || !/^\p{Script=Han}{3,16}$/u.test(name)) continue;
      for (const size of [3, 2]) {
        if (name.length <= size) continue;
        const short = name.slice(-size);
        if (distinctNames.some(other => other !== name && other.endsWith(short))) continue;
        const topic = new RegExp('(?:^|[\\s，,。！？：:「『“*]|[这那][一]?[枚张把块只件支个])' + short
          + '(?:[，,。！？：:\\s]|(?:还|仍|一直|就|正)?(?:在|归|放|搁|留|由|属|没动|未动))', 'u');
        if (topic.test(text(content))) {
          names.add(name);
          break;
        }
      }
    }
    const units = (item) => {
      if (item.unit) return item.unit;
      const matchedKind = lexicon.itemKinds.find((entry) => item.name.endsWith(entry.suffix));
      return matchedKind?.units || '';
    };
    const allUnits = Array.from(new Set([...lexicon.itemKinds.map((entry) => entry.units).join(''), '枚', '颗', '封', '张', '把', '盏', '块', '支', '个'])).map(escape).join('');
    const countRe = new RegExp(`(?:^|[，,。！？”」\\s*])([一二两三四五六七八九十\\d]+)([${allUnits}])[，,\\s*]*(?:都(?:还)?在|全在|一(?:[${allUnits}])不(?:多|少))`, 'gu');
    for (const match of text(content).matchAll(countRe)) {
      const candidates = [...new Set(items.filter(item => units(item).includes(match[2])).map(item => item.name))];
      if (candidates.length === 1 && question.includes(candidates[0])) names.add(candidates[0]);
    }
  }
  return [...names];
}

export function isItemReceipt(quote,name) {
  return new RegExp(`(?:接过|接住|接下)(?:了)?(?:这|那)?(?:一)?(?:枚|封|个|把|张)?${escape(name)}`,'u').test(quote);
}

export function resolveItemReferences({items=[],quote='',content='',actors=[],player='',actor='',source='user',messageId='',memory=null}={}) {
  const lexicon = resolveDomainLexicon(memory);
  const itemKinds = lexicon.itemKinds;
  content=text(content);quote=text(quote);
  const at=content.indexOf(quote);
  const prior=physicalContext(at<0?'':content.slice(0,at)).slice(-500);
  const knownContainers=[...new Set(items.flatMap(item=>item.container?[item.container]:[lexicon.containers.find(c=>text(item.location).includes(c))]).filter(Boolean))];
  const placeOf = value=>{
    const s=text(value);
    const nested=s.match(lexicon.fixturesPattern)?.[0];
    if(nested)return nested.replace(/地上|地板/u,'地面').replace(/空屉/u,'抽屉');
    if(/(?:柜台|柜面|台面|桌面)(?:的)?(?:下|下方|下面)/u.test(s))return s.match(/桌面/u)?'桌面下':'柜台下';
    if(/(?:柜台|柜面|台面|桌面)(?:的)?(?:旁边|旁|附近)/u.test(s))return s.match(/桌面/u)?'桌面旁':'柜台旁';
    return s.match(lexicon.surfacesPattern)?.[0]?.replace(/柜面|台面/u,'柜台') || '';
  };
  const woodenLabel=woodenContainerIn(quote);
  const compatibleContainers=woodenLabel?knownContainers.filter(c=>containersEquivalent(c,woodenLabel)):[];
  const moved=[];
  let containerSourceConflict=false;
  if(source==='assistant') for(const c of knownContainers){
    const label=compatibleContainers.includes(c)?woodenLabel:c;
    const direct=new RegExp(`(?:把|将)(?:那只|这只|整只|那|这)?${escape(label)}(?:(?:往|向)(?:柜台|柜面|台面)(?:里侧|内侧|外侧|中间|正中)(?:挪|推)|放|移|搬|端|取|挪|推|留在|停在)|^${escape(label)}被(?:放|移|搬|挪|推)`, 'u').test(quote);
    const long=new RegExp(`(?:把|将)([^，,；;。！？]{0,64}?)${escape(label)}(?:从([^，,；;。！？]{1,20}?))?(?:搬到|搬至|挪到|挪至|移到|移至|推到|推至|放到|放在|放回|端到|端至)`, 'u').exec(quote);
    if(!direct && (!long || /从|取出|拿出/u.test(long[1])))continue;
    const sourcePlace=long?placeOf(long[2]||long[1]):'';
    const knownPlaces=items.filter(item=>item.container===c || (!item.container && text(item.location).includes(c))).map(item=>placeOf(item.location));
    // Unknown location does not prove a conflict and remains a candidate.
    if(sourcePlace && knownPlaces.length && knownPlaces.every(p=>p && p!==sourcePlace)) {containerSourceConflict=true;continue;}
    moved.push({container:c,sourcePlace,knownPlaces});
  }
  // An exact, specific label can identify its saved box over a generic label
  // only if every generic candidate is known to be somewhere else. Shared or
  // unknown locations do not prove two references identify different boxes.
  if(moved.length>1 && woodenLabel){
    const exact=moved.filter(x=>x.container===woodenLabel);
    if(exact.length===1){
      const target=exact[0], specific=/^(?:杉木|樟木|松木|檀木|楠木|榆木|桐木|柏木|槐木|柳木|桃木|梨木|枣木)/u.test(woodenLabel);
      if(specific && target.knownPlaces.length && target.knownPlaces.every(Boolean)
        && moved.filter(x=>x!==target).every(x=>x.knownPlaces.length && x.knownPlaces.every(p=>p && !target.knownPlaces.includes(p)))) moved.splice(0,moved.length,target);
    }
  }
  if(moved.length>1)return {matches:[],ambiguous:true,basis:'container-alias-ambiguous',wholeContainer:''};
  const selected=moved[0];
  // “合上匣子，把它留在柜台” refers to the just-closed container, not
  // automatically to its contents. Require an immediately adjacent box
  // antecedent and a unique known label; intervening objects stay ambiguous.
  const closedBoxAnaphor=source==='assistant' && knownContainers.length===1
    && /^(?:把|将)它(?:留在|放在|放到|放回|搬到|搬至|挪到|推到|收进|放进|放入)/u.test(quote)
    && /(?:合上|扣上|盖上)(?:这只|那只|这|那)?(?:木匣|铁匣|匣子|匣盖)[，,；;\s*]*$/u.test(prior);
  // A demonstrative bare 匣 is only linked to the recently named box when
  // it is the unique tracked container and no competing box intervenes.
  const recent=prior.slice(-160), recentBox=[...recent.matchAll(/青瓷匣|瓷匣|竹匣|铜匣|玉匣|铁匣|(?:[\u4e00-\u9fff]{0,3})?木匣/gu)].at(-1);
  const bareBox=source==='assistant' && knownContainers.length===1 && recentBox
    && containersEquivalent(knownContainers[0],woodenContainerIn(recentBox[0])||recentBox[0])
    && !/(?:另一|另一个|另只|另一只|第二只|其他|拿起|取出|拿出|一只|一个)(?:[^，,；;。！？]{0,12})(?:匣|盒)/u.test(recent.slice(recentBox.index+recentBox[0].length))
    && /(?:把|将)(?:这|那)匣(?:子)?(?:推进|推入|推到|推至|放进|放入|放回|放在|放到|搬到|搬至|挪到|挪至|端到|端至)/u.test(quote);
  const wholeContainer=selected?.container || (closedBoxAnaphor||bareBox?knownContainers[0]:'') || (source==='assistant' && knownContainers.length===1 && /(?:把|将)(?:那只|这只|整只|整个|那|这)?匣子(?:(?:往|向)(?:柜台|柜面|台面)(?:里侧|内侧|外侧|中间|正中)(?:挪|推)|放|移|搬|端|取|挪|推|停在)/u.test(quote)?knownContainers[0]:'');
  if(containerSourceConflict && !wholeContainer)return {matches:[],ambiguous:true,basis:'container-source-conflict',wholeContainer:''};
  const named=items.filter(x=>quote.includes(x.name));
  let candidates=named.length?named:items.filter(x=>itemKinds.some(({suffix,pattern})=>x.name.endsWith(suffix)&&pattern.test(quote)));
  let basis=named.length?'name':candidates.length?'kind':'';
  if(wholeContainer){candidates=items.filter(x=>(x.container===wholeContainer || (!x.container && text(x.location).includes(wholeContainer))) && (!selected?.sourcePlace || !placeOf(x.location) || placeOf(x.location)===selected.sourcePlace));basis='container-move';}
  const containers=[...new Set(items.map(x=>x.container).filter(Boolean))];
  const container=containers.find(c=>quote.includes(c));
  if(!candidates.length && container){candidates=items.filter(x=>x.container===container);basis='container';}
  // A carrier is bound only by a nearby physical description linking it to a
  // unique item kind. The mere existence of a box in the scene proves nothing.
  if(!candidates.length && source==='assistant') {
    const carrier=quote.match(/(?:木托|托盘|纸包|布包|瓷匣|木匣|铁匣)/u)?.[0];
    if(carrier){
      const sentences=prior.split(/[。！？\n]/u).map(x=>x.trim()).filter(Boolean);
      const anchor=sentences.findLast(s=>s.includes(carrier));
      if(anchor && /托住|垫着|包住|裹住|装着|盛着|放进|收进|捏起|取下来/u.test(anchor)) {
        const matched=items.filter(x=>anchor.includes(x.name)||itemKinds.some(({suffix,pattern})=>x.name.endsWith(suffix)&&pattern.test(anchor)));
        if(new Set(matched.map(x=>x.name)).size===1){candidates=matched;basis='carrier';}
      }
    }
  }
  // Relational references must identify the source, not the action destination.
  const sourcePart=quote.split(/(?:放在|放到|放进|塞进|放回|收进|交给|递给|交到|递到|滑到|移到|落到|落入|赠给|送给|归还给)/u)[0];
  const place=sourcePart.match(/(木匣|铁匣|匣|抽屉|柜台|台面|桌面|随身袋)(?:里|中|内|上|边)(?:的|那|这)/u)?.[1];
  const holder=list(actors).find(name=>new RegExp(`${escape(name)}(?:手里|手中|保管|拿着|持有)|由${escape(name)}保管`, 'u').test(sourcePart));
  const owner=list([player,...actors]).find(name=>new RegExp(`属于${escape(name)}|归${escape(name)}所有`, 'u').test(sourcePart));
  if(owner)candidates=(candidates.length?candidates:items).filter(x=>x.owner===owner);
  let holderName=holder||'';
  if(!holderName && /[她他]手(?:里|中)|[她他]保管|(?:前者|后者)(?:手里|手中|保管)/u.test(sourcePart)) {
    const reference=sourcePart.match(/前者|后者|她|他/u)?.[0]||'';
    const resolved=resolveActorReference({reference,content,quote,actors:list(actors).filter(x=>x!==player)});
    const holding=[...new Set((candidates.length?candidates:items).map(x=>/保管/u.test(sourcePart)?(x.custodian||x.holder):x.holder).filter(x=>x&&x!==player))];
    holderName=resolved.matches.length===1?resolved.matches[0]:holding.length===1?holding[0]:'';
    if(!holderName)return {matches:[],ambiguous:true,basis:'holder'};
  }
  if(place || holderName){
    if(!candidates.length)candidates=items;
    if(place)candidates=candidates.filter(x=>locationKey(x.location).includes(locationKey(place))||locationKey(x.container).includes(locationKey(place)));
    if(holderName)candidates=candidates.filter(x=>x.holder===holderName || (/保管/u.test(sourcePart)&&x.custodian===holderName));
    basis='relation';
  }
  if(!candidates.length && /前者|后者/u.test(quote)){
    const mentions=[...new Set(items.map(x=>x.name))].flatMap(name=>[...prior.matchAll(new RegExp(escape(name),'gu'))].map(m=>({name,at:m.index})) ).sort((a,b)=>a.at-b.at);
    const names=[...new Set(mentions.slice(-2).map(x=>x.name))];
    if(names.length===2){candidates=items.filter(x=>x.name===names[/后者/u.test(quote)?1:0]);basis='ordered';}
  }
  if(!candidates.length && /它|(?:这|那)(?:一)?(?:枚|封|只|个)|(?:油)?纸包/u.test(quote)){
    // Search the nearest paragraph containing an explicit item; an intervening
    // new object or actor blocks fallback, including objects absent from the ledger.
    const tail=prior.split(/[。！？\n]/u).map(x=>x.trim()).filter(Boolean).slice(-2).join('。');
    const names=[...new Set(items.filter(x=>tail.includes(x.name)).map(x=>x.name))];
    const anchor=names.length===1?tail.lastIndexOf(names[0]):-1;
    if(anchor>=0 && !/(?:另|又|接着)?(?:取出|拿出|拿起|端起).{0,8}(?:杯|碗|书|笔|盘|匙|钥匙)/u.test(tail.slice(anchor+names[0].length))){
      candidates=items.filter(x=>x.name===names[0]);basis='antecedent';
    }
  }
  // Use physical custody to disambiguate equal-name lots; a request alone never
  // permits an NPC to extract anything from the player's inventory.
  if(source==='assistant') candidates=candidates.filter(x=>x.holder!==player && (!x.holder||x.holder===actor||isItemReceipt(quote,x.name)));
  else if(/取回|拿回|收回/u.test(quote)) candidates=candidates.filter(x=>x.holder!==player);
  else candidates=candidates.filter(x=>x.holder===player);
  const explicitMultiple=named.length>0 && new Set(named.map(x=>x.name)).size>1;
  const anyCarriedUnit=source==='user' && /(?:一|1)(?:枚|颗|封|张|把|件|块)/u.test(quote) && candidates.every(x=>x.holder===player && x.location==='随身');
  const interchangeable=candidates.length>1 && new Set(candidates.map(x=>JSON.stringify([x.name,x.owner,x.holder,x.location,anyCarriedUnit?'':x.container||'']))).size===1;
  const possibleContents=candidates.filter(x=>!messageId || x.evidence?.messageId!==messageId || x.evidence?.quote!==quote);
  const containerAmbiguous=wholeContainer && (()=>{
    if(new Set(possibleContents.map(x=>JSON.stringify([x.holder,x.location]))).size>1)return true;
    if(possibleContents.length<2)return false;
    // Same label, person and surface do not establish a shared container
    // instance. Accept a current explicit enumeration or one common accepted
    // source that actually places every item/quantity in this box.
    const countsProved=source=>[...new Set(possibleContents.map(x=>x.name))].every(name=>{
      const total=possibleContents.filter(x=>x.name===name).reduce((sum,x)=>sum+x.quantity,0);
      return source.includes(name) && referenceQuantity(source,name,total,{resolved:true})===total;
    });
    const beforeMove=quote.split(/搬到|搬至|挪到|挪至|移到|移至|推到|推至|放到|放在|放回|端到|端至/u)[0];
    const explicitContents=/(?:装着|装有|盛着|盛有|内有|放着)[^，,；;。！？]{0,64}(?:木匣|铁匣|青瓷匣|瓷匣|竹匣|铜匣|玉匣)/u.test(beforeMove) && countsProved(beforeMove);
    const proof=possibleContents[0].evidence;
    const sharedEvidence=proof && typeof proof==='object' && proof.messageId && proof.quote
      && possibleContents.every(item=>item.evidence?.messageId===proof.messageId && item.evidence?.quote===proof.quote)
      && proof.quote.includes(wholeContainer) && /放进|放入|收进|装进|置入|装着|盛着/u.test(proof.quote) && countsProved(proof.quote);
    return !(explicitContents || sharedEvidence);
  })();
  const ambiguous=!!containerAmbiguous || (candidates.length>1 && !explicitMultiple && !interchangeable && !wholeContainer);
  return {matches:ambiguous?[]:candidates.map(x=>x.id),ambiguous,basis,interchangeable,wholeContainer:wholeContainer||''};
}

export function referenceQuantity(quote,name,available,{resolved=false}={}){
  const number=v=>/^\d+$/.test(v)?Number(v):v==='两'?2:v==='十'?10:'零一二三四五六七八九'.indexOf(v);
  const exact=quote.match(new RegExp(`([一二两三四五六七八九十\\d]+)(?:枚|个|张|封|瓶|颗|把|件|块|份)${escape(name)}`,'u'));
  if(exact)return number(exact[1]);
  if(resolved){
    // Counts in a later description (two people, another tool, two adjacent
    // letters) do not quantify this named object. Exact named counts above
    // still take priority; unresolved aliases keep their conservative fallback.
    const countScope=quote.includes(name)?quote.split(/[，,；;]/u).find(clause=>clause.includes(name)):quote;
    const count=countScope.match(/([一二两三四五六七八九十\d]+)(?:枚|个|张|封|瓶|颗|把|件|块|份)/u);
    if(count)return number(count[1]);
    if(/(?:那|这)(?:一)?(?:枚|封|个|只)|前者|后者/u.test(quote))return 1;
  }
  if(available===1)return 1;
  return /全部|所有|剩下的/u.test(quote)?available:null;
}
