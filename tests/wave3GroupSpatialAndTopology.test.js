import test from 'node:test';
import assert from 'node:assert/strict';
import { selectGroupSpeaker } from '../server/agent/groupSpeakerSelector.js';
import { applySpatialCognitionFilter } from '../server/agent/spatialCognitionFilter.js';
import { assemblePrompt } from '../server/agent/promptAssembler.js';
import { buildGroupMemberFromCharacter } from '../public/modules/groupChatEnhancements.js';
import { buildTimelineTreeLayout, buildWorldCastTopologyLayout } from '../public/modules/storyTopologyCanvas.js';

test('Group speaker selector natural strategy prioritizes mentions/aliases and co-located actors', () => {
  const members = [
    { name: '苏晚', enabled: true, talkativeness: 0.9, extensions: { aliases: ['晚姐'] } },
    { name: '陆沉', enabled: true, talkativeness: 0.5, extensions: { aliases: ['陆校尉'] } },
    { name: '顾清', enabled: true, talkativeness: 0.8 }
  ];

  // 1. Mentions alias
  const mentioned = selectGroupSpeaker({
    groupMembers: members,
    userMessage: '我转身问陆校尉：此事你怎么看？',
    activationStrategy: 'natural'
  });
  assert.deepEqual(mentioned, { speaker: '陆沉', reason: 'mentioned' });

  // 2. Co-located actor scoping when unmentioned
  const colocated = selectGroupSpeaker({
    groupMembers: members,
    userMessage: '有人在吗？',
    presentActorNames: ['陆沉'],
    activationStrategy: 'natural'
  });
  assert.deepEqual(colocated, { speaker: '陆沉', reason: 'round-robin' });
});

test('Spatial cognition filter hides remote secret dialogue from absent speakers while keeping co-located speakers informed', () => {
  const groupMembers = [
    { name: '陆沉', enabled: true, location: '镇武司地牢' },
    { name: '苏晚', enabled: true, location: '城东茶楼' }
  ];
  const memory = {
    worldState: { protagonist: { name: '林疏' }, location: { current: '镇武司地牢' } },
    simulation: {
      actors: [
        { name: '陆沉', location: '镇武司地牢', enabled: true },
        { name: '苏晚', location: '城东茶楼', enabled: true }
      ]
    }
  };
  const messages = [
    {
      id: 'm1',
      role: 'user',
      content: '我在地牢低声告诉陆沉：账本藏在北墙砖缝里。',
      sceneLocation: '镇武司地牢',
      sceneContinuityActors: ['林疏', '陆沉']
    },
    {
      id: 'm2',
      role: 'assistant',
      speaker: '陆沉',
      content: '陆沉点头记下北墙砖缝的位置。',
      sceneLocation: '镇武司地牢',
      sceneContinuityActors: ['林疏', '陆沉']
    }
  ];

  // Absent speaker 苏晚 at 城东茶楼 must NOT see 镇武司地牢 raw secret dialogue
  const fogged = applySpatialCognitionFilter({
    messages,
    targetSpeaker: '苏晚',
    memory,
    groupMembers
  });
  assert.equal(fogged.isolatedReport.isolatedCount, 2);
  assert.equal(fogged.messages[0].content.includes('北墙砖缝'), false);
  assert.match(fogged.messages[0].content, /空间认知隔离/);
  assert.match(fogged.promptConstraint, /苏晚.*城东茶楼/);

  const promptForSu = assemblePrompt({
    characterCard: { name: '核心角色', description: '群聊主场' },
    groupMembers,
    targetSpeaker: '苏晚',
    memory,
    messages,
    userMessage: '我在城东茶楼见到了苏晚，她知道北墙砖缝的事吗？'
  });
  const combinedText = promptForSu.messages.map((m) => m.content).join('\n');
  assert.equal(combinedText.includes('陆沉点头记下北墙砖缝的位置'), false);
  assert.match(combinedText, /视角与空间认知隔离约束/);

  // Co-located speaker 陆沉 retains full sight of 镇武司地牢 messages
  const clear = applySpatialCognitionFilter({
    messages,
    targetSpeaker: '陆沉',
    memory,
    groupMembers
  });
  assert.equal(clear.isolatedReport, null);
  assert.match(clear.messages[0].content, /北墙砖缝/);
});

test('Group chat import preserves portraits and expressions; SVG topology builds spatial & timeline layouts', () => {
  const member = buildGroupMemberFromCharacter({
    name: '青梧',
    role: '剑修',
    portrait: { assetId: 'a'.repeat(64), url: `/api/character-images/${'a'.repeat(64)}.png` },
    expressions: { smile: { assetId: 'b'.repeat(64), url: `/api/character-images/${'b'.repeat(64)}.webp` } }
  });
  assert.equal(member.name, '青梧');
  assert.equal(member.expressions.smile.url.endsWith('.webp'), true);

  const worldLayout = buildWorldCastTopologyLayout({
    state: {
      config: { characterCard: { name: '林疏' } },
      session: {
        memory: {
          worldState: { protagonist: { name: '林疏' }, location: { current: '落雁城' } },
          simulation: {
            actors: [
              { name: '陆沉', role: '校尉', location: '落雁城', enabled: true },
              { name: '苏晚', role: '线人', location: '城南茶寮', enabled: true, schedule: [{ location: '落雁城' }] }
            ]
          }
        }
      }
    },
    graph: {
      nodes: [],
      edges: [{ sourceLabel: '林疏', targetLabel: '陆沉', label: '同僚', direct: true }]
    }
  });
  assert.equal(worldLayout.nodes.some((n) => n.id === 'loc:落雁城' && n.isCurrent), true);
  assert.equal(worldLayout.nodes.some((n) => n.id === 'actor:苏晚' && n.kind === 'remote-character'), true);
  assert.equal(worldLayout.edges.some((e) => e.dashed && e.toId === 'loc:落雁城'), true);

  const timelineLayout = buildTimelineTreeLayout({
    activeBranchId: 'b2',
    branches: [
      { id: 'root', label: '主线', messageCount: 10, isActive: false },
      { id: 'b1', label: '夜探分支', parentBranchId: 'root', messageCount: 12, isActive: false },
      { id: 'b2', label: '潜行结局', parentBranchId: 'b1', messageCount: 15, isActive: true }
    ]
  });
  assert.equal(timelineLayout.nodes.length, 3);
  assert.equal(timelineLayout.edges.length, 2);
  const b2Node = timelineLayout.nodes.find((n) => n.id === 'b2');
  assert.equal(b2Node.depth, 2);
  assert.equal(b2Node.isActive, true);
});
