import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveDomainLexicon } from '../server/simulation/domainLexicon.js';
import { mentionedItemNames, resolveItemReferences } from '../server/simulation/itemReferences.js';
import { agreementScope, renderAgreementGuard } from '../server/agent/agreementGuard.js';
import { planRecommendedActions } from '../server/agent/decisionPlanner.js';

test('domainLexicon keeps built-in default vocabulary when no custom lexicon is supplied', () => {
  const lexicon = resolveDomainLexicon(null);
  assert.ok(lexicon.containers.includes('青瓷匣'));
  assert.ok(lexicon.woodMaterials.includes('檀木'));

  const names = mentionedItemNames({
    items: [{ name: '清心丹' }],
    content: '药丸还在掌心。'
  });
  assert.deepEqual(names, ['清心丹']);
});

test('custom genre lexicon extends item, container and discovery detection to modern detective stories', () => {
  const memory = {
    ruleSystem: {
      lexicon: {
        containers: ['证物袋', '档案盒'],
        fixtures: ['证物柜', '审讯室'],
        itemKinds: [{ suffix: '录音笔', units: '支个' }],
        discoveryObjects: ['带血证物袋']
      }
    },
    worldState: {
      protagonist: { name: '林川' },
      itemLedger: [
        { id: 'item-1', name: '加密录音笔', holder: '林川', location: '证物柜', container: '证物袋' }
      ],
      commitments: []
    }
  };

  const names = mentionedItemNames({
    items: memory.worldState.itemLedger,
    content: '那支录音笔还在吗？',
    memory
  });
  assert.deepEqual(names, ['加密录音笔']);

  const resolved = resolveItemReferences({
    items: memory.worldState.itemLedger,
    quote: '林川把证物袋放进证物柜。',
    content: '林川把证物袋放进证物柜。',
    player: '林川',
    source: 'user',
    memory
  });
  assert.deepEqual(resolved.matches, ['item-1']);

  const scope = agreementScope(memory, '林川把证物袋放回证物柜。');
  assert.equal(scope.active, true);

  const plan = planRecommendedActions({
    assistantContent: '审讯室门缝下忽然露出一个带血证物袋。',
    memory,
    recentMessages: []
  });
  assert.equal(plan.decision?.kind, 'investigation');
  assert.match(plan.decision?.focus || '', /带血证物袋/);
});

test('narrativeMode free bypasses heavy syntactic agreement guards while stable keeps them active', () => {
  const memory = {
    worldState: {
      commitments: [{ id: 'c1', status: 'committed', title: '暂存协议', terms: '酉时归还', counterparty: '苏月白' }]
    }
  };

  const freeScope = agreementScope(memory, '我把药丸交给她。', { narrativeMode: 'free' });
  assert.equal(freeScope.active, false);
  assert.equal(renderAgreementGuard(memory, '我把药丸交给她。', { narrativeMode: 'free' }), '');

  const stableScope = agreementScope(memory, '我把药丸交给她。', { narrativeMode: 'stable' });
  assert.equal(stableScope.active, true);
  assert.match(renderAgreementGuard(memory, '我把药丸交给她。', { narrativeMode: 'stable' }), /已确认约定的执行边界/);
});
