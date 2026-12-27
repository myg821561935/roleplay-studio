import { describesDeparture } from './commitmentAvailability.js';

const rows = value => Array.isArray(value) ? value : [];
const text = value => String(value || '').trim();
const normalize = value => text(value).replace(/\s+/gu, '').toLocaleLowerCase();
const traveling = value => /^(?:traveling|travelling|in[- ]transit|en[- ]route)$/iu.test(text(value)) || /途中|赶路中/u.test(text(value));
const knownPlace = value => value && !/^(?:未知|未定|待确认|unknown|unspecified)$/iu.test(value);
const localSpot = /^(?:的)?(?:柜台|药柜|桌|桌子|门|窗)(?:前|后|旁|边|内侧)?(?:[一二三四五六七八九十数几\d]+步(?:远)?)?$/u;
const venue = /^(药铺|客栈|茶馆|书房|院子|大厅)$/u;
const localSuffix = /(?:的)?(?:柜台|药柜|桌子|桌|门|窗)(?:前|后|旁|边|内侧)?(?:[一二三四五六七八九十数几\d]+步(?:远)?)?$/u;

// “临街”修饰门窗，不表示跨过门槛。只识别室内相对位置，不把另一家店或街对面的门当成本地。
export function indoorFixturePosition(value, scene) {
  if (!knownPlace(scene) || /门外|店外|铺外|街上|巷口|途中/u.test(scene)) return false;
  const position = normalize(value)
    .replace(/^(?:铺子|店里|屋里|屋内|铺内|店内|室内|房间里)的?/u, '')
    .replace(/(?:向外|往外|朝外|侧耳|低头|抬头|探头|俯身)?(?:望|看|瞧|听|打量|张望|眺望|凝视|观察)(?!.*(?:跨出|走出|离开|迈出|走向|前往|走到|出门)).*$/u, '');
  const spot = position.match(/(?:木门|店门|门|窗户|窗|药柜|柜台|货架|药架|木桌|桌子|桌)(?:口|边|旁|侧|前|后|内侧|里侧|旁边|边上|前头|后头|前面|后面)(?:站着|坐着|停下|停住|站定)?$/u);
  if (!spot) return false;
  // 多个定语次序不固定，留下地名、其他店名或方向不明的成分时保留原地点判定。
  return position.slice(0, spot.index).replace(/临街|临巷|朝街|靠墙|靠窗|靠门|朝南|朝北|朝东|朝西|半掩着?|半开着?|关着|紧闭|敞开|打开|[那这一扇格排张只的]/gu, '') === '';
}

// A model may put a whole activity into a location field. A local fixture at
// the beginning is not evidence of a different scene, but it also cannot by
// itself establish which venue or room the actor occupies. Keep it unknown so
// the model's explicit presence is preserved without inventing a location.
function descriptiveLocalPosition(value,sceneLocation) {
  const position=normalize(value);
  if(/[·/]/u.test(position))return null;
  // An unqualified indoor corner can introduce a descriptive fixture, e.g.
  // “墙角那口半人高的榆木药柜前蹲下”. The description does not identify
  // a different scene; it also does not prove a specific venue by itself.
  const match=position.match(/^(?:(?:墙角|屋角|室内|店内|铺内)(?:那|这)?(?:口|只|个)?[^街巷城镇店铺房院门·/]{0,20})?(?:的)?(?:柜台|药柜|桌子|桌|门|窗|药架|货架)(?:前头|后头|旁边|边上|前面|后面|内侧|里侧|前|后|旁|边|上)(.+)$/u);
  if(!match)return null;
  const tail=match[1].replace(/^[，,；;：:]*/u,'');
  // Explicit completed departures remain stronger than a local prefix.
  const departure=tail.match(/^(?:(?:已经|已|随后|然后|接着|转身|便|就|又|再)){0,4}(?:离开|走出)(?:了)?(药铺|客栈|茶馆|书房|院子|大厅)/u);
  if(departure && normalize(sceneLocation).includes(departure[1]))return 'absent';
  return 'unknown';
}

function compatibleLocalScene(left, right) {
  const parts = value => normalize(value).split(/[·/]/u);
  const a = parts(left), b = parts(right);
  const aRoom = a.pop(), bRoom = b.pop();
  // Never erase two explicit geographical qualifiers or two shop owners.
  if (a.length && b.length && a.join('·') !== b.join('·')) return false;
  const aSubroom=aRoom.match(/前堂|后堂|里间|外间|铺面|店面/u)?.[0], bSubroom=bRoom.match(/前堂|后堂|里间|外间|铺面|店面/u)?.[0];
  if(aSubroom && bSubroom && aSubroom!==bSubroom)return false;
  const room = value => value.replace(localSuffix, '').replace(/(?:(?:铺面|店面)(?:内侧|里侧|内|中|里)?|前堂|后堂|里间|外间|内|中|里)$/u, '');
  const x = room(aRoom), y = room(bRoom);
  if (!x || !y) return !a.length && !b.length;
  return x === y || (venue.test(x) && y.endsWith(x)) || (venue.test(y) && x.endsWith(y));
}

// A venue and its named internal area overlap, but a broad venue coordinate
// does not itself prove which room someone occupies. Parse the venue boundary
// before interpreting relative details so “外堂” is not confused with “门外”.
function venueLocation(value) {
  const parts=normalize(value).split(/[·/]/u),leaf=parts.pop()||'';
  const match=leaf.match(/^(.*?)(药铺|客栈|茶馆|书房|院子|大厅)(.*)$/u);
  if(!match)return null;
  const [,owner,kind,tail]=match;
  const outside=/^(?:的)?(?:门外|铺外|店外|院外|楼外|外面|外侧|附近|隔壁|对面|对街|前街|后街|外街|街上|巷口|路口)/u.test(tail);
  const area=tail.match(/^(?:的)?((?:铺面|店面)|(?:前|后|里|内|外|东|西|南|北|正|大|小)(?:厅|堂|间|室|院|厢|房))/u)?.[1]||'';
  let rest=area?tail.slice(tail.indexOf(area)+area.length):tail;
  rest=rest.replace(/^(?:内侧|里侧|外侧|东侧|西侧|南侧|北侧|内|里|中)/u,'');
  const recognized=!rest || localSpot.test(rest) || /^(?:的)?(?:柜面|台面|桌面|药架|货架)(?:前|后|旁|边|内侧|里侧|上)?$/u.test(rest);
  return {qualifier:parts.join('·'),owner,kind,area,outside,recognized};
}

function venueRelation(left, right) {
  const a=venueLocation(left),b=venueLocation(right);
  if(!a || !b)return null;
  if(a.qualifier && b.qualifier && a.qualifier!==b.qualifier)return 'distinct';
  if(a.kind!==b.kind || (a.owner && b.owner && a.owner!==b.owner))return 'distinct';
  if(a.outside || b.outside)return 'distinct';
  if(a.area && b.area && a.area!==b.area) {
    const side=value=>/^(?:前堂|外堂|前厅|外厅|外间|铺面|店面|正堂|正厅|大堂|大厅)$/u.test(value)?'front'
      :/^(?:后堂|内堂|里堂|后厅|内厅|里间|内室|后院)$/u.test(value)?'back':'';
    const first=side(a.area),second=side(b.area);
    return first && second && first!==second ? 'distinct' : 'unknown';
  }
  return a.recognized && b.recognized ? 'compatible' : 'unknown';
}

// 时空栏会把局部坐标追加在完整店名后。先确定地名和场所，再核对剩余部分
// 是否全是店内位置。不能仅因前缀相同就忽略门外、隔壁或后院等实际转场。
const furniture = /^(?:靠窗|临窗|靠墙|临街|靠门)?(?:木|矮|长|方|竹|石|茶|药|货)?(?:柜台|桌子|案几|柜|桌|案|架|炉|灶|柱|窗户|窗|座位|座|门板|门框|门联|门柱|门扇|门槛)(?:一侧|旁边|边上|前面|后面|内侧|里侧|附近|[前后旁侧边畔下角])?$/u;
function venueDetail(label) {
  const parts = label.replace(/[·/—–-]+/gu, '').match(/^(.{2,48}?)(山门(?:外|内)?(?:石阶|崖畔)?|崖畔|山脚|山腰)?(茶棚|茶馆|药铺|酒馆|客栈|书院)(.*)$/u);
  if (!parts) return null;
  const tail = parts[4].replace(/^[，,、：:]+/u, '').replace(/^[（(]([^（）()]+)[）)]$/u, '$1');
  const detail = tail.replace(/^(?:的)?(?:内侧|里侧|内|里|中)(?:的)?/u, '').replace(/^的/u, '');
  const local = !detail || furniture.test(detail) || /^(?:门边|门内|门内侧|门旁)$/u.test(detail);
  // 陌生的室内方位不能坐实人物在场，也不足以证明其离开。保留已有场景名单。
  const uncertain = !local && /^[\p{Script=Han}]{1,14}(?:旁边|内侧|里侧|[旁侧边畔])$/u.test(detail)
    && !/外|门口|隔壁|对面|街|巷|路|山|园|院|堂|房|室|店|铺|楼|馆|棚|阁|桥|渡口|途中|离开|走出/u.test(detail);
  return { root: parts[1], spot: parts[2] || '', type: parts[3], local, uncertain };
}

function qualifiedVenueRelation(left, right) {
  const a = venueDetail(left), b = venueDetail(right);
  if (!a || !b || a.root !== b.root || a.type !== b.type) return null;
  if (a.spot && b.spot && a.spot !== b.spot) {
    const refinement = [a.spot, b.spot].includes('山门') &&
      [a.spot, b.spot].every(spot => /^山门(?:石阶|崖畔)?$/u.test(spot));
    if (!refinement) return null;
  }
  if (a.local && b.local) return 'same';
  return (a.local || a.uncertain) && (b.local || b.uncertain) ? 'unknown' : null;
}

// Scene labels can be qualified ("望舒仙市·药铺") or local ("药铺").
// Compare whole components, not arbitrary substrings such as 东巷 vs 东巷口.
export function sameSceneLocation(left, right) {
  const a = normalize(left), b = normalize(right);
  if (!knownPlace(a) || !knownPlace(b)) return false;
  return a === b || qualifiedVenueRelation(a, b) === 'same' || a.endsWith(`·${b}`) || b.endsWith(`·${a}`)
    || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

export function currentSceneLocation(memory = {}) {
  const location = memory.worldState?.location;
  return text(typeof location === 'string' ? location : location?.current || location?.name);
}

// A negative spatial fact overrides a model frame, a speaker label, or a stale
// current-act entry. Unknown actors remain unknown: mentioning someone is not
// enough to manufacture a canonical location or move them back into the scene.
export function actorScenePresence(memory, name, sceneLocation = currentSceneLocation(memory)) {
  if (normalize(name) === normalize(memory?.worldState?.protagonist?.name)) return 'present';
  const actor = rows(memory?.simulation?.actors).find(x => normalize(x.name) === normalize(name))
    || rows(memory?.worldState?.characters).find(x => normalize(x.name) === normalize(name));
  if (!actor) return 'unknown';
  const location = text(actor.location), status = text(actor.status);
  const together = sameSceneLocation(location, sceneLocation);
  const structuredRelation=knownPlace(location) && knownPlace(sceneLocation) ? venueRelation(location,sceneLocation) : null;
  const localAlias = structuredRelation==='compatible' || (structuredRelation===null && knownPlace(location) && knownPlace(sceneLocation) && compatibleLocalScene(location,sceneLocation));
  // Travel is relative to the player's scene: companions can travel together.
  if (traveling(status)) return together ? 'present' : 'absent';
  if (actor.present === false || /^(?:absent|departed)$/iu.test(status) || describesDeparture(status)) return 'absent';
  if (indoorFixturePosition(location, sceneLocation)) return /^(?:在场|present)$/iu.test(status) ? 'present' : 'unknown';
  const descriptive=knownPlace(sceneLocation) && descriptiveLocalPosition(location,sceneLocation);
  if(descriptive)return descriptive;
  if (!together && structuredRelation === 'distinct') return 'absent';
  if (!together && qualifiedVenueRelation(normalize(location), normalize(sceneLocation)) === 'unknown') return 'unknown';
  if (knownPlace(location) && knownPlace(sceneLocation) && !together) {
    // Local positions extend a known room without changing the shared scene.
    const base = normalize(sceneLocation), spot = normalize(location);
    const bases = [base, ...(!/[·/]/u.test(spot) ? [base.split(/[·/]/u).at(-1)] : [])];
    const sceneLeaf = base.split(/[·/]/u).at(-1);
    // A short unqualified venue can be refined by its proprietor/room in the
    // frame. Treat that alias as uncertain, not evidence of physical absence.
    const venueAlias = !/[·/]/u.test(spot) && /药铺|客栈|茶馆|书房|院子|大厅/u.test(spot)
      && sceneLeaf.includes(spot) && /^(?:前堂|后堂|里间|外间|铺面|店面|内|中|里)?$/u.test(sceneLeaf.slice(sceneLeaf.indexOf(spot) + spot.length));
    const local = localAlias || structuredRelation==='unknown' || venueAlias || localSpot.test(spot) || bases.some(place => spot.startsWith(place) && localSpot.test(spot.slice(place.length)));
    if (!local) return 'absent';
  }
  return together || (localAlias && /^(?:在场|present)$/iu.test(status)) ? 'present' : 'unknown';
}

export function confirmedSceneCompanions(memory = {}) {
  const player = memory.worldState?.protagonist?.name;
  const people = [...rows(memory.simulation?.actors), ...rows(memory.worldState?.characters)];
  const departed = new Set(rows(memory.sceneContinuity?.actors).filter(person => person?.status === 'departed').map(person => person.actor));
  return [...new Set(people.filter(person => person?.name && person.name !== player
    && !departed.has(person.name) && /^(?:在场|present)$/iu.test(text(person.status)) && person.present !== false)
    .map(person => person.name))].filter(name => actorScenePresence(memory, name) === 'present');
}

// Called after adjudication, both for the decision preview and the committed
// turn. This only reconciles projections; it never writes actor/world facts.
export function reconcileMessagePresence(message, memory) {
  const frame = message?.turnFrame;
  if (frame?.validation?.status !== 'accepted' || !frame.scene) return;
  const location = currentSceneLocation(memory) || frame.scene.location;
  // A grounded room refinement is more specific than the model's broad venue
  // label. Keep the frame and its displayed location aligned with that fact.
  const currentVenue=venueLocation(location), frameVenue=venueLocation(frame.scene.location);
  if(currentVenue?.area && frameVenue && !frameVenue.area && venueRelation(location,frame.scene.location)==='compatible')frame.scene.location=location;
  const names = [...new Set([...rows(frame.scene.presentActors), ...rows(memory.simulation?.actors)
    .filter(actor => /^(?:在场|present)$/iu.test(text(actor.status)) && actorScenePresence(memory,actor.name,location)==='present')
    .map(actor=>actor.name)])];
  frame.scene.presentActors = names.filter(name => actorScenePresence(memory, name, location) !== 'absent');
  const line = `在场：${frame.scene.presentActors.join('、') || '未明确'}`;
  for (const panels of [frame.panels, message.roleplayPanels]) {
    if (typeof panels?.sceneStatus === 'string') {
      panels.sceneStatus = panels.sceneStatus.replace(/^在场[：:][^\n]*$/gmu, line);
      if(frame.scene.location===location && currentVenue?.area && frameVenue && !frameVenue.area)
        panels.sceneStatus=panels.sceneStatus.replace(/^地点[：:][^\n]*$/gmu,`地点：${location}`);
    }
  }
}
