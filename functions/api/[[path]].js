import {json, fail, authed, login, logout, locked, claude, github, db, paperList, savePaper, spentToday, limitUsd, kstDay, broadcastData, saveBroadcast, studyProgress, saveStudy, tts, ttsInfo} from '../../lib/server.js';
import {studioData, saveStudio, getAsset, putAsset} from '../../lib/studio.js';
import {getCatalog, putCatalog, editCatalog} from '../../lib/catalog.js';
import {dailyList, dailyGet, saveDaily} from '../../lib/daily.js';
import {scraps} from '../../lib/scrap.js';
import {topics} from '../../lib/topics.js';
import {docu} from '../../lib/docu.js';
import {deepGet, deepMake} from '../../lib/deep.js';

// /api/* : 서버 일. 논문 목록, 공부 주제, 방송국 기록 보기는 암호 없이 열리고, 방송 보내기는 방송국 열쇠, 나머지(공부 진도·스크랩 포함)는 기기 암호가 필요하다.
export async function onRequest(ctx) {
  const {request: req, env} = ctx;
  const url = new URL(req.url);
  const parts = Array.isArray(ctx.params.path) ? ctx.params.path : [];
  const head = parts[0] || '', rest = parts.slice(1).join('/');
  try {
    if (head === 'login' && req.method === 'POST') return await login(req, env);
    if (head === 'logout' && req.method === 'POST') return logout();
    if (head === 'papers' && req.method === 'GET') {
      const d = await db(env);
      if (!d) return fail('hub_setup', '서버에 DB(D1)가 아직 연결되지 않았어요.', 503);
      return json(await paperList(d, env, url.origin));
    }
    // 일일 보고: 읽기는 공개, 보내기는 김실장 열쇠(HUB_DAILY_TOKEN)만
    if (head === 'daily' && !rest) {
      if (req.method === 'GET') return await dailyList(env, url.origin);
      if (req.method === 'POST') return await saveDaily(req, env);
    }
    if (head === 'daily' && rest && !rest.includes('/') && req.method === 'GET') return await dailyGet(env, url.origin, rest);
    if (head === 'broadcast' && !rest) {
      if (req.method === 'GET') return await broadcastData(env, url.origin);
      if (req.method === 'POST') return await saveBroadcast(req, env, url.origin);
    }
    // 방송국 앵커·세트: 설정 읽기와 그림 읽기는 공개, 그림 올리기는 방송국 열쇠나 기기 암호, 설정 고치기는 기기 암호
    if (head === 'broadcast' && rest === 'studio') {
      if (req.method === 'GET') return await studioData(req, env);
      if (req.method === 'POST') return await saveStudio(req, env);
    }
    if (head === 'broadcast' && rest.startsWith('asset/')) {
      if (req.method === 'GET') return await getAsset(req, env, rest.slice(6));
      if (req.method === 'PUT' || req.method === 'DELETE') return await putAsset(req, env, rest.slice(6));
    }
    // 배경·앵커 목록: 읽기는 공개, PC에서 보내기는 방송국 열쇠만, 이름·조합 고치기는 기기 암호만
    if (head === 'broadcast' && rest === 'catalog') {
      if (req.method === 'GET') return await getCatalog(env);
      if (req.method === 'PUT') return await putCatalog(req, env);
      if (req.method === 'POST') return await editCatalog(req, env);
    }
    // 다큐제작실: 공개 없음. 방송국 열쇠와 기기 암호를 안에서 나눠 확인한다
    if (head === 'docu') return await docu(req, env, parts.slice(1));
    // 공부 주제: 읽기는 공개, 등록과 단원 붙이기는 기기 암호
    if (head === 'topics' && !rest.includes('/') && req.method === 'GET') return await topics(req, env, rest);
    // 심화: 저장된 소개 읽기는 공개, 새로 쓰기는 아래에서 기기 암호를 확인한 뒤
    if (head === 'deep' && !rest && req.method === 'GET') return await deepGet(env, url.searchParams.get('repo'));
    if (!(await authed(req, env))) return locked();
    if (head === 'me') return json({ok: true});
    if (head === 'usage') {
      const d = await db(env);
      return json({day: kstDay(), limit: limitUsd(env), ...(d ? await spentToday(d) : {usd: 0, calls: 0})});
    }
    if (head === 'claude' && req.method === 'POST') return await claude(req, env, ctx);
    if (head === 'gh' && rest) return await github(req, env, rest);
    if (head === 'papers' && req.method === 'POST') return await savePaper(req, env, url.origin);
    if (head === 'tts' && !rest) {
      if (req.method === 'POST') return await tts(req, env);
      if (req.method === 'GET') return await ttsInfo(env);
    }
    if (head === 'scraps' && !rest && ['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) return await scraps(req, env);
    if (head === 'topics' && !rest.includes('/') && req.method === 'POST') return await topics(req, env, rest);
    if (head === 'deep' && !rest && req.method === 'POST') return await deepMake(req, env, ctx);
    if (head === 'study' && rest && !rest.includes('/')) {
      if (req.method === 'GET') return await studyProgress(env, rest);
      if (req.method === 'POST') return await saveStudy(req, env, rest);
    }
    return fail('not_found_error', '없는 주소예요.', 404);
  } catch (e) {
    return fail('api_error', '서버 오류: ' + (e && e.message || e), 500);
  }
}
