import { initialItemLedger } from '../simulation/groundedLedger.js';
import { mentionedItemNames } from '../simulation/itemReferences.js';

// Rejected item actions cannot promote model-authored scene summaries or frame
// evidence into established facts. An independently accepted move of the same
// item keeps its frame intact; unknown item IDs cannot identify claims safely.
export function reconcileRejectedItemClaims(message, adjudication, memory) {
  const accepted = (adjudication?.accepted || []).map(x=>x.action).filter(x=>x?.type?.startsWith('item.'));
  const rejected = (adjudication?.rejected || []).map(x=>x.action).filter(x=>x?.type?.startsWith('item.')
    && !accepted.some(a=>a.itemId && a.itemId===x.itemId && a.type===x.type
      && ['holder','location','container','owner'].every(key=>x[key]===undefined || a[key]===x[key])));
  if (!rejected.length) return false;
  const items=initialItemLedger(memory);
  const affected=items.filter(item=>rejected.some(action=>action.itemId===item.id
    || (action.itemId && item.id?.split(':')[0]===action.itemId)));
  if(!affected.length)return false;
  const affectedNames=new Set(affected.map(x=>x.name));
  const mentions=value=>mentionedItemNames({items,content:String(value||'')}).some(name=>affectedNames.has(name));
  const frame=message?.turnFrame;
  if(frame?.validation?.status==='accepted') {
    if(mentions(frame.scene?.summary))frame.scene.summary='';
    if(mentions(frame.stateDelta?.summary))frame.stateDelta.summary='';
    if(Array.isArray(frame.evidence))frame.evidence=frame.evidence.filter(value=>!mentions(value?.text ?? value));
    if(Array.isArray(frame.stateDelta?.facts))frame.stateDelta.facts=frame.stateDelta.facts.filter(value=>!mentions(value?.text ?? value));
    frame.validation.factAdmission='candidate-only';
    frame.validation.groundedFactCount=0;
  }
  // Scene panels are separate projections; remove only lines which name an
  // affected tracked item, keeping unrelated location and character details.
  for(const panels of [frame?.panels,message?.roleplayPanels]) if(panels && typeof panels==='object') {
    for(const key of ['sceneStatus','characterStatus','relationshipStatus','nextCharacter']) {
      if(typeof panels[key]==='string')panels[key]=panels[key].split('\n').filter(line=>!mentions(line)).join('\n');
    }
  }
  return true;
}
