const AUTH_TOKEN_KEY = 'steel-process-card-auth-token';
const DESKTOP_KEY = 'steel-desktop-session';

// Keep an empty marker on logout: this tab must never fall back to another user.
export function isDesktopTab() {
  return window.sessionStorage.getItem(DESKTOP_KEY) !== null;
}

export function getAuthToken() {
  if (typeof window === 'undefined') {
    return '';
  }

  return window.sessionStorage.getItem(DESKTOP_KEY) ?? window.localStorage.getItem(AUTH_TOKEN_KEY) ?? '';
}

export function setAuthToken(token: string) {
  if (typeof window === 'undefined') {
    return;
  }

  if (isDesktopTab()) window.sessionStorage.setItem(DESKTOP_KEY,token);
  else window.localStorage.setItem(AUTH_TOKEN_KEY, token);
}

export function clearAuthToken() {
  if (typeof window === 'undefined') {
    return;
  }

  if (isDesktopTab()) window.sessionStorage.setItem(DESKTOP_KEY,'');
  else window.localStorage.removeItem(AUTH_TOKEN_KEY);
}

// Run once before React mounts, including during development StrictMode.
export async function enterDesktop() {
  const ticket = location.hash.slice(1);
  history.replaceState(null,'','/desktop-entry');
  window.sessionStorage.setItem(DESKTOP_KEY,'');
  const base=import.meta.env.VITE_API_BASE ?? '';
  const failed='链接已过期、已使用或待办已变更，请从消息助手重新打开。';
  if (!/^[a-f0-9]{64}$/.test(ticket)) throw new Error(failed);
  const response=await fetch(base+'/api/auth/desktop-exchange',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket}),redirect:'error'
  });
  if(!response.ok)throw new Error(failed);
  const {token,target,user}=await response.json();
  if(!token || !user?.id || !(target==='/' || /^\/cards\/[a-zA-Z0-9_-]+\/print$/.test(target)))throw new Error(failed);
  const browserToken=localStorage.getItem(AUTH_TOKEN_KEY);
  if(browserToken) {
    const me=await fetch(base+'/api/auth/me',{headers:{Authorization:'Bearer '+browserToken},cache:'no-store'});
    const other=me.ok ? (await me.json()).user : null;
    if(other && other.id!==user.id && !window.confirm(
      `浏览器账号：${other.displayName}（${other.username}）\n助手账号：${user.displayName}（${user.username}）\n\n仅在本标签页使用助手账号，其他页面不变。是否继续？`)) {
      await fetch(base+'/api/auth/logout',{method:'POST',headers:{Authorization:'Bearer '+token}});
      throw new Error('已取消进入，原浏览器账号未改变。');
    }
  }
  setAuthToken(token);
  history.replaceState(null,'',target);
}
