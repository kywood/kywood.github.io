import {sharePage} from '../../../../lib/share.js';

// /hub/daily/s/<날짜>/<이름표> : 남에게 공유한 기사 한 건. 암호 없이 열린다.
export async function onRequestGet({request, env, params}) {
  return sharePage(env, new URL(request.url).origin, Array.isArray(params.path) ? params.path : []);
}
