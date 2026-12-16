import { writeJson } from '../lib/http.js';
import { ApiError, readRequestJson, validateMutatingRequest } from './http.js';

export async function handleDataBankRoutes({ req, res, url, dataBankService }) {
  if (!dataBankService) return false;

  if (req.method === 'GET' && url.pathname === '/api/databank/documents') {
    const sessionId = String(url.searchParams.get('sessionId') || '').trim();
    const storyId = String(url.searchParams.get('storyId') || '').trim();
    const documents = dataBankService.listDocuments({ sessionId, storyId });
    writeJson(res, 200, { documents });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/databank/documents') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    try {
      const document = await dataBankService.addDocument({
        scopeType: body.scopeType || 'story',
        scopeId: body.scopeId || '',
        title: body.title || '未命名资料',
        content: body.content || ''
      });
      writeJson(res, 201, { document });
      return true;
    } catch (error) {
      if (error.message === 'EMPTY_DOCUMENT_CONTENT') throw new ApiError(400, 'EMPTY_DOCUMENT_CONTENT');
      if (error.message === 'DOCUMENT_TOO_LARGE') throw new ApiError(413, 'DOCUMENT_TOO_LARGE');
      throw error;
    }
  }

  const docMatch = url.pathname.match(/^\/api\/databank\/documents\/([^/]+)$/);
  if (docMatch && req.method === 'PATCH') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const document = dataBankService.updateDocument(decodeURIComponent(docMatch[1]), body);
    if (!document) throw new ApiError(404, 'DOCUMENT_NOT_FOUND');
    writeJson(res, 200, { document });
    return true;
  }

  if (docMatch && req.method === 'DELETE') {
    validateMutatingRequest(req);
    const deleted = dataBankService.deleteDocument(decodeURIComponent(docMatch[1]));
    if (!deleted) throw new ApiError(404, 'DOCUMENT_NOT_FOUND');
    writeJson(res, 200, { deleted: true });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/databank/search') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const result = await dataBankService.search({
      query: body.query || '',
      sessionId: body.sessionId || '',
      storyId: body.storyId || '',
      topK: body.topK || 5
    });
    writeJson(res, 200, result);
    return true;
  }

  return false;
}
