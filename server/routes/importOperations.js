import { previewImportPayload } from '../character/importPreview.js';
import { worldBookIdentity } from '../agent/factCards.js';
import { countPromptResourceModules } from '../resources/promptBundle.js';
import { ApiError } from './http.js';
import { getApiSession, getEditableSessionConfig } from './sessionRouteHelpers.js';

export function previewImport(payload) {
  try {
    return previewImportPayload(payload);
  } catch {
    throw new ApiError(400, 'INVALID_IMPORT_PAYLOAD');
  }
}

export async function saveImportedCharacterPortrait(assetService, payload) {
  try {
    return await assetService.saveCharacterPortrait(payload);
  } catch (error) {
    if (error?.code === 'CHARACTER_IMAGE_TOO_LARGE') {
      throw new ApiError(413, 'CHARACTER_IMAGE_TOO_LARGE');
    }
    throw error;
  }
}

export async function commitImport({ assetService, configService, sessionService, resourceLibraryService, body }) {
  const payload = body.payload ?? body;
  const preview = previewImport(payload);
  if (preview.kind === 'character-card') {
    const savedAssets = typeof assetService.saveCharacterAssets === 'function'
      ? await assetService.saveCharacterAssets(payload)
      : { portrait: await saveImportedCharacterPortrait(assetService, payload), expressions: {}, backgrounds: [] };
    if (savedAssets?.portrait) preview.importData.characterCard.portrait = savedAssets.portrait;
    if (savedAssets?.expressions && Object.keys(savedAssets.expressions).length) {
      preview.importData.characterCard.expressions = {
        ...savedAssets.expressions,
        ...(preview.importData.characterCard.expressions || {})
      };
    }
    if (Array.isArray(savedAssets?.backgrounds) && savedAssets.backgrounds.length) {
      preview.importData.characterCard.extensions = {
        ...(preview.importData.characterCard.extensions || {}),
        stageBackgrounds: savedAssets.backgrounds
      };
    }
  }
  const source = body.source || {};
  const inspection = await resourceLibraryService.inspectPreview(preview, source);
  if (inspection.verdict === 'blocked') {
    throw new ApiError(422, 'RESOURCE_IMPORT_NOT_READY');
  }
  if (preview.kind === 'plugin-manifest') {
    const result = await resourceLibraryService.installPluginManifest(preview.importData.pluginManifest);
    preview.inspection = result.inspection;
    return {
      preview,
      applyMode: 'plugin-registry',
      plugin: result.plugin,
      installStatus: result.installStatus,
      importedWorldBookCount: 0,
      libraryResources: []
    };
  }
  if (preview.kind === 'content-pack') {
    let result;
    try {
      result = await resourceLibraryService.installContentPackBundle(
        preview.importData.contentPackBundle,
        source,
        {
          inspection,
          compatibilityReview: body.compatibilityReview
        }
      );
    } catch (error) {
      if (String(error?.code || '').startsWith('RESOURCE_PACK_')) {
        throw new ApiError(409, error.code, error.message);
      }
      throw error;
    }
    preview.inspection = result.inspection;
    return {
      preview,
      applyMode: 'content-pack-library',
      pack: result.pack,
      installStatus: result.installStatus,
      importedWorldBookCount: 0,
      libraryResources: []
    };
  }
  const libraryResult = await resourceLibraryService.savePreview(preview, source, { inspection });
  preview.inspection = libraryResult.inspection;
  if (preview.kind === 'prompt-preset' || preview.kind === 'regex-preset' || preview.kind === 'prompt-module') {
    return {
      preview,
      applyMode: 'prompt-library',
      importedWorldBookCount: 0,
      parsedWorldBookCount: 0,
      promptModuleCount: libraryResult.resources.reduce((sum, resource) => (
        sum + countPromptResourceModules(resource)
      ), 0),
      generationSettings: preview.importData?.promptPreset?.generationSettings || {},
      libraryResources: libraryResult.resources
    };
  }
  const applyToActiveConfig = body.applyToActiveConfig !== false;
  if (!applyToActiveConfig) {
    return {
      preview,
      applyMode: 'library-only',
      importedWorldBookCount: 0,
      parsedWorldBookCount: Number(preview.summary?.worldBookCount || 0),
      libraryResources: libraryResult.resources
    };
  }
  if (preview.kind === 'character-card') {
    const characterCard = await assetService.saveCharacter(preview.importData.characterCard);
    let importedWorldBook = [];
    if (preview.importData.worldBook?.length) {
      const wbAsset = await assetService.saveWorldBook(
        null,
        characterCard.name + '的设定集',
        preview.importData.worldBook
      );
      importedWorldBook = wbAsset.entries;
    }
    let worldBook = importedWorldBook;
    if (body.sessionId) {
      const session = await getApiSession(sessionService, body.sessionId);
      session.config = await getEditableSessionConfig({ configService, session });
      const existingWorldBook = Array.isArray(session.config.worldBook) ? session.config.worldBook : [];
      const existingIds = new Set(existingWorldBook.map(worldBookIdentity));
      const additions = importedWorldBook.filter((entry) => !existingIds.has(worldBookIdentity(entry)));
      session.config.characterCard = characterCard;
      session.config.worldBook = [...existingWorldBook, ...additions];
      await sessionService.saveSession(session);
      worldBook = session.config.worldBook;
    } else {
      await configService.saveCharacterCard(characterCard);
    }
    return {
      preview,
      applyMode: 'active-config',
      characterCard,
      worldBook,
      importedWorldBookCount: importedWorldBook.length,
      libraryResources: libraryResult.resources
    };
  }

  if (preview.kind === 'world-book') {
    const fileStem = String(source.fileName || '').split(/[\\/]/).pop().replace(/\.(?:json|ya?ml|txt)$/i, '').trim();
    const derivedTitle = fileStem && !/^(?:world|world[-_]?book|lore[-_]?book|import)$/i.test(fileStem) ? fileStem : '';
    const worldBook = await assetService.saveWorldBook(null, preview.title || derivedTitle || '导入的世界书', preview.importData.worldBook);
    return {
      preview,
      applyMode: 'active-config',
      worldBook,
      importedWorldBookCount: worldBook.entries?.length || 0,
      libraryResources: libraryResult.resources
    };
  }

  throw new ApiError(400, 'INVALID_IMPORT_PAYLOAD');
}
