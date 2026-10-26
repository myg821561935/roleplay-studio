import { describesDeparture } from './commitmentAvailability.js';

const rows = value => Array.isArray(value) ? value : [];
const text = value => String(value || '').trim();
const normalize = value => text(value).replace(/\s+/gu, '').toLocaleLowerCase();
const traveling = value => /^(?:traveling|travelling|in[- ]transit|en[- ]route)$/iu.test(text(value)) || /途中|赶路中/u.test(text(value));
const knownPlace = value => value && !/^(?:未知|未定|待确认|unknown|unspecified)$/iu.test(value);
const localSpot = /^(?:的)?(?:柜台|药柜|桌|桌子|门|窗)(?:前|后|旁|边|内侧)?(?:[一二三四五六七八九十数几\d]+步(?:远)?)?$/u;
const venue = /^(药铺|客栈|茶馆|书房|院子|大厅)$/u;
const localSuffix = /(?:的)?(?:柜台|药柜|桌子|桌|门|窗)(?:前|后|旁|边|内侧)?(?:[一二三四五六七八九十数几\d]+步(?:远)?)?$/u;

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

// Scene labels can be qualified ("望舒仙市·药铺") or local ("药铺").
// Compare whole components, not arbitrary substrings such as 东巷 vs 东巷口.
export function sameSceneLocation(left, right) {
  const a = normalize(left), b = normalize(right);
  if (!knownPlace(a) || !knownPlace(b)) return false;
  return a === b || a.endsWith(`·${b}`) || b.endsWith(`·${a}`)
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
  if (describesDeparture(status)) return 'absent';
  const descriptive=knownPlace(sceneLocation) && descriptiveLocalPosition(location,sceneLocation);
  if(descriptive)return descriptive;
  if(!together && structuredRelation==='distinct')return 'absent';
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
