import test from 'node:test';
import assert from 'node:assert/strict';

import { extractChapterAnchors } from '../public/modules/fateBranchDrawer.js';
import {
  createAmbientSoundscapeController,
  pickVoiceForSpeaker,
  resolveAmbientSoundscapeMood
} from '../public/modules/ambientSoundscape.js';
import { enhanceDialogueSpeechButtons } from '../public/modules/theaterStageEnhancements.js';

test('extractChapterAnchors builds readable timeline directory anchors from scene banners and bookmarks', () => {
  const anchors = extractChapterAnchors([
    { id: 'u1', role: 'user', content: '启程' },
    {
      id: 'a1',
      role: 'assistant',
      bookmarkLabel: '血神宫受牌',
      bookmarked: true,
      content: '绯月赠予血玉令牌。'
    },
    {
      id: 'a2',
      role: 'assistant',
      content: '# 故事时间｜所在地点\n\n**元会历 3726 年·腊月二十三·未时初刻**\n**南离火洲·北境边缘·古战场·葬仙坡外围**\n\n灵舟疾驰而来。'
    },
    {
      id: 'a3',
      role: 'assistant',
      excluded: true,
      content: '已排除的消息不应该出现'
    }
  ]);

  assert.equal(anchors.length, 2);
  assert.deepEqual(anchors[0], {
    turn: 1,
    messageIndex: 1,
    messageId: 'a1',
    label: '血神宫受牌',
    bookmarked: true
  });
  assert.deepEqual(anchors[1], {
    turn: 2,
    messageIndex: 2,
    messageId: 'a2',
    label: '古战场·葬仙坡外围',
    bookmarked: false
  });
});

test('pickVoiceForSpeaker deterministically maps speaker names and ambientSoundscape resolves scene mood', () => {
  const v1 = pickVoiceForSpeaker('绯月');
  const v2 = pickVoiceForSpeaker('绯月');
  assert.equal(v1, v2);
  assert.ok(['nova', 'shimmer', 'echo', 'fable', 'onyx', 'alloy'].includes(v1));

  assert.equal(resolveAmbientSoundscapeMood({ mode: 'auto', sceneText: '细雨打在青石板上', theme: 'eye-care' }), 'rain');
  assert.equal(resolveAmbientSoundscapeMood({ mode: 'auto', sceneText: '南离火洲炽热熔岩', theme: 'eye-care' }), 'hearth');
  assert.equal(resolveAmbientSoundscapeMood({ mode: 'auto', sceneText: '北冥风雪扑面', theme: 'soft' }), 'wind');
  assert.equal(resolveAmbientSoundscapeMood({ mode: 'wind', sceneText: '细雨', theme: 'eye-care' }), 'wind');

  const controller = createAmbientSoundscapeController({
    state: { session: { messages: [{ role: 'assistant', content: '窗外暴雨倾盆。' }] } },
    documentObject: { documentElement: { getAttribute: () => 'eye-care' }, getElementById: () => null },
    windowObject: {},
    storage: { getItem: () => null, setItem: () => {} }
  });
  assert.equal(controller.resolveCurrentMood(), 'rain');
  assert.equal(controller.isActive(), false);
});

test('enhanceDialogueSpeechButtons mounts line-level speak controls on dialogue blockquotes only when enabled', () => {
  const blocks = [
    {
      children: [],
      querySelector: () => null,
      append(node) { this.children.push(node); }
    }
  ];
  const doc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        className: '',
        dataset: {},
        textContent: '',
        title: '',
        attributes: new Map(),
        setAttribute(k, v) { this.attributes.set(k, v); }
      };
    }
  };
  const messagesEl = {
    querySelectorAll: (sel) => (sel === 'blockquote.narrative-block--dialogue' ? blocks : [])
  };

  enhanceDialogueSpeechButtons({ messagesEl, enabled: false, documentObject: doc });
  assert.equal(blocks[0].children.length, 0);

  enhanceDialogueSpeechButtons({ messagesEl, enabled: true, documentObject: doc });
  assert.equal(blocks[0].children.length, 1);
  assert.equal(blocks[0].children[0].className, 'narrative-dialogue-speak');
  assert.equal(blocks[0].children[0].textContent, '🔊');
});
