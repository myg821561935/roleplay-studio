import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeCharacterCard, normalizeWorldBookEntry, normalizePromptModule } from '../config/configService.js';
import { extractCharacterCardAssets, extractCharacterCardImage } from '../character/characterCardImport.js';

const CHARACTER_IMAGE_DIR = 'assets/character-images';
const MAX_CHARACTER_IMAGE_BYTES = 12 * 1024 * 1024;
const EXT_TO_MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const MIME_TO_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

export class AssetService {
  constructor(store) {
    this.store = store;
  }

  async listAssets() {
    const [characterFiles, worldBookFiles, promptModuleFiles] = await Promise.all([
      this.store.list('assets/characters').catch(() => []),
      this.store.list('assets/world-books').catch(() => []),
      this.store.list('assets/prompt-modules').catch(() => [])
    ]);

    const loadValidJsons = async (files, dir) => {
      const items = await Promise.all(
        files
          .filter(f => f.endsWith('.json'))
          .map(async f => {
            try {
              const data = await this.store.read(`${dir}/${f}`, null);
              return { id: f.replace(/\.json$/, ''), ...data };
            } catch {
              return null;
            }
          })
      );
      return items.filter(Boolean);
    };

    const characters = await loadValidJsons(characterFiles, 'assets/characters');
    const worldBooks = await loadValidJsons(worldBookFiles, 'assets/world-books');
    const promptModules = await loadValidJsons(promptModuleFiles, 'assets/prompt-modules');

    return { characters, worldBooks, promptModules };
  }

  async saveCharacter(character) {
    const normalized = normalizeCharacterCard(character);
    const id = normalized.extensions?.assetId || crypto.randomUUID();
    normalized.extensions = { ...normalized.extensions, assetId: id };

    await this.store.write(`assets/characters/${id}.json`, normalized);
    return normalized;
  }

  async saveCharacterImageBytes(image, source = 'embedded-character-card') {
    if (!image?.bytes) return null;
    if (image.bytes.length > MAX_CHARACTER_IMAGE_BYTES) {
      const error = new Error('CHARACTER_IMAGE_TOO_LARGE');
      error.code = 'CHARACTER_IMAGE_TOO_LARGE';
      throw error;
    }

    const mimeType = EXT_TO_MIME[image.ext] || String(image.mimeType || 'image/png');
    const ext = MIME_TO_EXT[mimeType] || 'png';
    const assetId = crypto.createHash('sha256').update(image.bytes).digest('hex');
    const relativePath = `${CHARACTER_IMAGE_DIR}/${assetId}.${ext}`;
    const filePath = this.store.resolve(relativePath);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, image.bytes);
    return {
      assetId,
      url: `/api/character-images/${assetId}.${ext}`,
      mimeType,
      width: image.width || 0,
      height: image.height || 0,
      source
    };
  }

  async saveCharacterPortrait(payload = {}) {
    const image = extractCharacterCardImage(payload);
    return this.saveCharacterImageBytes(image, 'embedded-character-card');
  }

  async saveCharacterAssets(payload = {}) {
    const extracted = extractCharacterCardAssets(payload);
    const portrait = await this.saveCharacterImageBytes(extracted.portrait, 'embedded-character-card');
    const expressions = {};
    for (const [key, img] of Object.entries(extracted.expressions || {})) {
      const saved = await this.saveCharacterImageBytes(img, 'charx-expression');
      if (saved) expressions[key] = saved;
    }
    const backgrounds = [];
    for (const bg of extracted.backgrounds || []) {
      const saved = await this.saveCharacterImageBytes(bg, 'charx-background');
      if (saved) backgrounds.push({ name: bg.name || '场景背景', ...saved });
    }
    return { portrait, expressions, backgrounds };
  }

  async readCharacterImage(assetId, ext = 'png') {
    const id = String(assetId || '').trim().toLowerCase();
    const safeExt = String(ext || 'png').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(id) || !EXT_TO_MIME[safeExt]) return null;
    try {
      return await readFile(this.store.resolve(`${CHARACTER_IMAGE_DIR}/${id}.${safeExt}`));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async readCharacterPortrait(assetId) {
    return this.readCharacterImage(assetId, 'png');
  }

  async saveWorldBook(id, title, entries) {
    const assetId = id || crypto.randomUUID();
    const normalizedEntries = entries.map(normalizeWorldBookEntry);

    const payload = {
      assetId,
      title: String(title || '未命名世界书'),
      entries: normalizedEntries
    };

    await this.store.write(`assets/world-books/${assetId}.json`, payload);
    return payload;
  }
}
