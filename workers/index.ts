import { MatchmakerDurableObject, MatchRoomDurableObject } from './matchDurableObjects';
import {
  getD1ArchivedHistory,
  handleD1Request,
  isD1SessionActive,
  type D1Env,
} from './d1Api';

interface WorkerAssets {
  fetch(request: Request): Promise<Response>;
}

interface WorkerEnv {
  ASSETS: WorkerAssets;
  DB?: D1Env['DB'];
  FIREBASE_PROJECT_ID?: string;
  MATCHMAKER: DurableObjectNamespace;
  MATCH_ROOM: DurableObjectNamespace;
}

interface AndroidAppRelease {
  version: string;
  apkSizeBytes: number;
  parts: Array<{ path: string; size: number }>;
}

function apiError(status: number, message: string): Response {
  return Response.json(
    { error: message },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

async function handleAndroidAppDownload(request: Request, env: WorkerEnv): Promise<Response> {
  const manifestRequest = new Request(new URL('/app-version.json', request.url), {
    headers: { 'Cache-Control': 'no-cache' },
  });
  const manifestResponse = await env.ASSETS.fetch(manifestRequest);
  if (!manifestResponse.ok) return apiError(503, 'A versão para download não está disponível.');

  let release: AndroidAppRelease;
  try {
    release = await manifestResponse.json() as AndroidAppRelease;
  } catch (error) {
    console.error('[app-download] Manifesto de versão inválido.', error);
    return apiError(503, 'Não foi possível carregar a versão para download.');
  }
  if (
    !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(release.version) ||
    !Number.isSafeInteger(release.apkSizeBytes) ||
    release.apkSizeBytes <= 0 ||
    !Array.isArray(release.parts) ||
    release.parts.length === 0 ||
    release.parts.some(part =>
      typeof part.path !== 'string' ||
      !part.path.startsWith(`/downloads/app/${release.version}/part-`) ||
      !Number.isSafeInteger(part.size) ||
      part.size <= 0
    ) ||
    release.parts.reduce((total, part) => total + part.size, 0) !== release.apkSizeBytes
  ) {
    console.error('[app-download] O manifesto da versão contém dados inválidos.');
    return apiError(503, 'A versão para download está configurada incorretamente.');
  }

  const headers = {
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="naruto-arena-mobile-${release.version}.apk"`,
    'Content-Length': String(release.apkSizeBytes),
    'Content-Type': 'application/vnd.android.package-archive',
    'X-Content-Type-Options': 'nosniff',
  };
  if (request.method === 'HEAD') return new Response(null, { headers });

  let partIndex = 0;
  let currentReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (partIndex < release.parts.length) {
          if (currentReader) {
            const result = await currentReader.read();
            if (!result.done) {
              controller.enqueue(result.value);
              return;
            }
            currentReader.releaseLock();
            currentReader = null;
            partIndex++;
            continue;
          }

          const partUrl = new URL(release.parts[partIndex].path, request.url);
          const partResponse = await env.ASSETS.fetch(new Request(partUrl, {
            headers: { 'Cache-Control': 'no-cache' },
          }));
          if (!partResponse.ok || !partResponse.body) {
            throw new Error(`Could not load Android APK part ${partIndex + 1}.`);
          }
          currentReader = partResponse.body.getReader();
        }
        controller.close();
      } catch (error) {
        console.error('[app-download] Falha ao transmitir o APK.', error);
        controller.error(error);
      }
    },
    async cancel(reason) {
      await currentReader?.cancel(reason);
    },
  });
  return new Response(body, { headers });
}

const MATCH_ROUTES = [
  '/api/matchmaking/',
  '/api/match/',
  '/api/user/online-battle-history',
];

function isMatchRoute(pathname: string): boolean {
  return MATCH_ROUTES.some(prefix => pathname.startsWith(prefix));
}

async function readUsername(request: Request): Promise<string | null> {
  const url = new URL(request.url);
  if (request.method === 'GET' || request.method === 'HEAD') {
    return url.searchParams.get('username')?.trim().toLowerCase() || null;
  }
  try {
    const body = await request.clone().json() as { username?: unknown };
    return typeof body.username === 'string' ? body.username.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/app/download' && (request.method === 'GET' || request.method === 'HEAD')) {
      return handleAndroidAppDownload(request, env);
    }
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/ws') {
      return env.ASSETS.fetch(request);
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return Response.json({ status: 'ok', version: 'd1-do-v1' }, {
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    if (!env.DB) return apiError(503, 'O banco D1 não está disponível.');

    if (url.pathname === '/api/admin/accounts/history' && request.method === 'GET') {
      const adminUsername = request.headers.get('X-Account-Username')?.trim().toLowerCase();
      if (adminUsername !== '2') {
        return apiError(403, 'Apenas o administrador autenticado pode consultar históricos.');
      }
      try {
        if (!await isD1SessionActive({ DB: env.DB }, '2', request.headers.get('X-Account-Session'))) {
          return apiError(403, 'Apenas o administrador autenticado pode consultar históricos.');
        }
      } catch (error) {
        console.error('[edge-gateway] Falha ao validar a sessão administrativa.', error);
        return apiError(502, 'Não foi possível validar a sessão administrativa.');
      }

      const username = url.searchParams.get('username')?.trim().toLowerCase() || '';
      if (!/^[a-z0-9_][a-z0-9_.-]{0,99}$/.test(username) || username === 'convidado') {
        return apiError(400, 'ID da conta inválido.');
      }

      try {
        const archived = await getD1ArchivedHistory({ DB: env.DB }, username, null);
        const historyUrl = new URL('/internal/admin/history', request.url);
        historyUrl.searchParams.set('username', username);
        const liveResponse = await env.MATCHMAKER
          .get(env.MATCHMAKER.idFromName('global-matchmaker'))
          .fetch(new Request(historyUrl));
        if (!liveResponse.ok) return apiError(502, 'Não foi possível carregar o histórico atual.');
        const live = await liveResponse.json() as { success?: boolean; matches?: Array<Record<string, unknown>> };
        if (!live.success || !Array.isArray(live.matches)) {
          return apiError(502, 'O histórico atual retornou dados inválidos.');
        }
        const matches = new Map<string, Record<string, unknown>>();
        for (const record of [...live.matches, ...archived]) {
          if (typeof record.roomId === 'string') matches.set(record.roomId, record);
        }
        return Response.json({
          success: true,
          matches: [...matches.values()].sort(
            (left, right) => Date.parse(String(right.finishedAt)) - Date.parse(String(left.finishedAt)),
          ),
        }, { headers: { 'Cache-Control': 'no-store' } });
      } catch (error) {
        console.error('[edge-gateway] Falha ao carregar histórico administrativo.', error);
        return apiError(502, 'Não foi possível carregar o histórico de partidas.');
      }
    }

    if (url.pathname === '/api/user/online-battle-history' && request.method === 'GET') {
      const username = url.searchParams.get('username')?.trim().toLowerCase();
      if (!username) return apiError(400, 'Nome de usuário é obrigatório.');
      try {
        const archived = await getD1ArchivedHistory({ DB: env.DB }, username);
        const liveResponse = await env.MATCHMAKER
          .get(env.MATCHMAKER.idFromName('global-matchmaker'))
          .fetch(request);
        if (!liveResponse.ok) return liveResponse;
        const live = await liveResponse.json() as { matches?: Array<Record<string, unknown>> };
        const matches = new Map<string, Record<string, unknown>>();
        for (const record of [...(live.matches || []), ...archived]) {
          if (typeof record.roomId === 'string') matches.set(record.roomId, record);
        }
        return Response.json({
          success: true,
          matches: [...matches.values()].sort(
            (left, right) => Date.parse(String(right.finishedAt)) - Date.parse(String(left.finishedAt)),
          ).slice(0, 5),
        }, { headers: { 'Cache-Control': 'no-store' } });
      } catch (error) {
        console.error('[edge-gateway] Falha ao combinar histórico D1 e Durable Object.', error);
        return apiError(502, 'Não foi possível carregar o histórico de partidas.');
      }
    }

    try {
      const response = await handleD1Request(request, {
        DB: env.DB,
        FIREBASE_PROJECT_ID: env.FIREBASE_PROJECT_ID,
        isUsernameInMatch: async username => {
          const statusUrl = new URL('/internal/account-status', request.url);
          statusUrl.searchParams.set('username', username);
          const statusResponse = await env.MATCHMAKER
            .get(env.MATCHMAKER.idFromName('global-matchmaker'))
            .fetch(new Request(statusUrl));
          if (!statusResponse.ok) throw new Error('Could not verify the account matchmaking status.');
          const status = await statusResponse.json() as { queuedOrInMatch?: unknown };
          return status.queuedOrInMatch === true;
        },
      });
      if (response) return response;
    } catch (error) {
      console.error('[d1-api] Falha ao processar requisição no D1.', error);
      return apiError(500, 'Falha ao processar a solicitação no armazenamento D1.');
    }

    if (url.pathname === '/ws' || isMatchRoute(url.pathname)) {
      if (url.pathname !== '/ws' && url.pathname !== '/api/user/online-battle-history') {
        const username = await readUsername(request);
        if (!username) return apiError(400, 'Nome de usuário é obrigatório.');
        try {
          const sessionToken = request.headers.get('X-Account-Session');
          if (!await isD1SessionActive({ DB: env.DB }, username, sessionToken)) {
            return apiError(401, 'Sessão da conta ausente ou revogada. Entre novamente.');
          }
        } catch (error) {
          console.error('[edge-gateway] Falha ao validar a sessão no D1.', error);
          return apiError(502, 'Não foi possível validar a sessão da conta.');
        }
      }

      const namespace = url.pathname === '/ws' ? env.MATCH_ROOM : env.MATCHMAKER;
      const objectId = url.pathname === '/ws'
        ? url.searchParams.get('roomId')
        : 'global-matchmaker';
      if (!objectId) return apiError(400, 'roomId é obrigatório para WebSocket.');
      return namespace.get(namespace.idFromName(objectId)).fetch(request);
    }

    return apiError(404, 'Rota da API não encontrada.');
  },
};

export { MatchmakerDurableObject, MatchRoomDurableObject };
