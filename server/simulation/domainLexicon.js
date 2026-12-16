const DEFAULT_WOOD_MATERIALS = [
  '杉木', '樟木', '松木', '檀木', '楠木', '榆木',
  '桐木', '柏木', '槐木', '柳木', '桃木', '梨木', '枣木'
];

const DEFAULT_CONTAINERS = [
  '青瓷匣', '瓷匣', '竹匣', '铜匣', '玉匣', '木匣', '铁匣'
];

const DEFAULT_FIXTURES = [
  '抽屉', '空屉', '木屉', '药柜', '窄柜', '书柜', '石柜', '木柜', '矮架',
  '前堂', '后堂', '地上', '地面', '地板'
];

const DEFAULT_SURFACES = [
  '柜台', '柜面', '台面', '桌面'
];

const DEFAULT_TIME_UNITS = [
  '酉', '戌', '亥', '子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申'
];

const DEFAULT_DISCOVERY_OBJECTS = [
  '黑匣子', '木匣子', '铁匣子', '玉匣子', '匣子', '黑匣', '木匣', '铁匣', '玉匣',
  '盒子', '木盒', '铁盒', '玉盒', '箱子', '木箱', '铁箱', '玉箱',
  '瓶子', '瓷瓶', '玉瓶', '药瓶', '灯盏', '铜灯', '符纸', '令牌', '玉牌'
];

const DEFAULT_ITEM_KINDS = [
  { suffix: '丹', pattern: /丹(?:药)?|药丸/u, units: '枚颗' },
  { suffix: '信', pattern: /(?<!相|自|确|深|坚)信(?!用|任|息|心|号|仰|念)|信封|(?:那|这)(?:一)?封/u, units: '封张' },
  { suffix: '剑', pattern: /剑/u, units: '把' },
  { suffix: '灯', pattern: /灯/u, units: '盏' },
  { suffix: '玉牌', pattern: /玉牌/u, units: '枚块' }
];

const LEXICON_CACHE = new Map();
const MAX_LEXICON_CACHE = 64;

export function resolveDomainLexicon(memory = null) {
  const custom = memory?.ruleSystem?.lexicon || memory?.worldState?.lexicon || null;
  if (!custom || typeof custom !== 'object') {
    return getCompiledLexicon('default', {});
  }
  const key = JSON.stringify(custom);
  return getCompiledLexicon(key, custom);
}

function getCompiledLexicon(cacheKey, custom) {
  if (LEXICON_CACHE.has(cacheKey)) return LEXICON_CACHE.get(cacheKey);

  const woodMaterials = mergeWordList(DEFAULT_WOOD_MATERIALS, custom.woodMaterials);
  const containers = mergeWordList(DEFAULT_CONTAINERS, custom.containers);
  const extraContainers = normalizeCustomWords(custom.containers);
  const fixtures = mergeWordList(DEFAULT_FIXTURES, custom.fixtures);
  const surfaces = mergeWordList(DEFAULT_SURFACES, custom.surfaces);
  const timeUnits = mergeWordList(DEFAULT_TIME_UNITS, custom.timeUnits);
  const discoveryObjects = mergeWordList(DEFAULT_DISCOVERY_OBJECTS, custom.discoveryObjects);

  const customKinds = Array.isArray(custom.itemKinds)
    ? custom.itemKinds
        .filter((entry) => entry && typeof entry.suffix === 'string' && entry.suffix.trim())
        .slice(0, 24)
        .map((entry) => {
          const suffix = entry.suffix.trim().slice(0, 24);
          return {
            suffix,
            pattern: new RegExp(escapeRegex(suffix), 'u'),
            units: String(entry.units || '个件枚').slice(0, 12)
          };
        })
    : [];

  const itemKinds = [
    ...DEFAULT_ITEM_KINDS,
    ...customKinds.filter((entry) => !DEFAULT_ITEM_KINDS.some((base) => base.suffix === entry.suffix))
  ];

  const compiled = {
    woodMaterials,
    containers,
    extraContainers,
    fixtures,
    surfaces,
    timeUnits,
    discoveryObjects,
    itemKinds,
    containersPattern: buildAlternationRegex(containers),
    extraContainersPattern: extraContainers.length ? buildAlternationRegex(extraContainers) : null,
    fixturesPattern: buildAlternationRegex(fixtures),
    surfacesPattern: buildAlternationRegex(surfaces),
    discoveryObjectPattern: buildAlternationRegex(discoveryObjects)
  };

  if (LEXICON_CACHE.size >= MAX_LEXICON_CACHE) {
    const firstKey = LEXICON_CACHE.keys().next().value;
    LEXICON_CACHE.delete(firstKey);
  }
  LEXICON_CACHE.set(cacheKey, compiled);
  return compiled;
}

function normalizeCustomWords(values) {
  if (!Array.isArray(values)) return [];
  return values
    .map((item) => String(item || '').trim())
    .filter((item) => item.length > 0 && item.length <= 24)
    .slice(0, 48);
}

function mergeWordList(defaults, extras) {
  return [...new Set([...defaults, ...normalizeCustomWords(extras)])]
    .sort((left, right) => right.length - left.length);
}

function buildAlternationRegex(words) {
  const escaped = words.map(escapeRegex).join('|');
  return new RegExp(`(?:${escaped})`, 'u');
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
