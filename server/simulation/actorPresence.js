import { describesDeparture } from './commitmentAvailability.js';

const rows = value => Array.isArray(value) ? value : [];
const text = value => String(value || '').trim();
const normalize = value => text(value).replace(/\s+/gu, '').toLocaleLowerCase();
const traveling = value => /^(?:traveling|travelling|in[- ]transit|en[- ]route)$/iu.test(text(value)) || /途中|赶路中/u.test(text(value));
const knownPlace = value => value && !/^(?:未知|未定|待确认|unknown|unspecified)$/iu.test(value);
const localSpot = /^(?:的)?(?:柜台|药柜|桌|桌子|门|窗)(?:前|后|旁|边|内侧)?(?:[一二三四五六七八九十数几\d]+步(?:远)?)?$/u;
const venue = /^(药铺|客栈|茶馆|书房|院子|大厅)$/u;
const localSuffix = /(?:的)?(?:柜台|药柜|桌子|桌|门|窗)(?:前|后|旁|边|内侧)?(?:[一二三四五六七八九十数几\d]+步(?:远)?)?$/u;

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
  const localAlias = knownPlace(location) && knownPlace(sceneLocation) && compatibleLocalScene(location,sceneLocation);
  // Travel is relative to the player's scene: companions can travel together.
  if (traveling(status)) return together ? 'present' : 'absent';
  if (describesDeparture(status)) return 'absent';
  if (knownPlace(location) && knownPlace(sceneLocation) && !together) {
    // Local positions extend a known room without changing the shared scene.
    const base = normalize(sceneLocation), spot = normalize(location);
    const bases = [base, ...(!/[·/]/u.test(spot) ? [base.split(/[·/]/u).at(-1)] : [])];
    const sceneLeaf = base.split(/[·/]/u).at(-1);
    // A short unqualified venue can be refined by its proprietor/room in the
    // frame. Treat that alias as uncertain, not evidence of physical absence.
    const venueAlias = !/[·/]/u.test(spot) && /药铺|客栈|茶馆|书房|院子|大厅/u.test(spot)
      && sceneLeaf.includes(spot) && /^(?:前堂|后堂|里间|外间|铺面|店面|内|中|里)?$/u.test(sceneLeaf.slice(sceneLeaf.indexOf(spot) + spot.length));
    const local = localAlias || venueAlias || localSpot.test(spot) || bases.some(place => spot.startsWith(place) && localSpot.test(spot.slice(place.length)));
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
  const names = [...new Set([...rows(frame.scene.presentActors), ...rows(memory.simulation?.actors)
    .filter(actor => /^(?:在场|present)$/iu.test(text(actor.status)) && actorScenePresence(memory,actor.name,location)==='present')
    .map(actor=>actor.name)])];
  frame.scene.presentActors = names.filter(name => actorScenePresence(memory, name, location) !== 'absent');
  const line = `在场：${frame.scene.presentActors.join('、') || '未明确'}`;
  for (const panels of [frame.panels, message.roleplayPanels]) {
    if (typeof panels?.sceneStatus === 'string') {
      panels.sceneStatus = panels.sceneStatus.replace(/^在场[：:][^\n]*$/gmu, line);
    }
  }
}
