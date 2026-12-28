// Spotify sign-in (PKCE, no secret) and the two player calls the app needs.
import { CLIENT_ID } from './config.js';

const TOKENS = 'lyrics.tokens', PENDING = 'lyrics.pending';
const SCOPES = 'user-read-currently-playing user-modify-playback-state';
const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');
const read = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const random = n => b64url(crypto.getRandomValues(new Uint8Array(n)));

export class SignedOut extends Error {}
export class Limited extends Error { constructor(seconds, quota) { super('limited'); this.seconds = seconds; this.quota = quota; } }

export const isConfigured = () => Boolean(CLIENT_ID);
export const isSignedIn = () => Boolean(read(TOKENS)?.refresh);

export async function signIn() {
  const verifier = random(64), state = random(16);
  localStorage.setItem(PENDING, JSON.stringify({ verifier, state }));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    client_id: CLIENT_ID, response_type: 'code', redirect_uri: redirectUri(), state, scope: SCOPES,
    code_challenge_method: 'S256', code_challenge: b64url(new Uint8Array(digest)),
  });
}

async function tokenRequest(body) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', body: new URLSearchParams({ client_id: CLIENT_ID, ...body }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (json.error === 'invalid_grant') { localStorage.removeItem(TOKENS); throw new SignedOut(); }
    throw new Error(json.error_description || `Spotify sign-in failed (${res.status})`);
  }
  localStorage.setItem(TOKENS, JSON.stringify({
    access: json.access_token,
    refresh: json.refresh_token ?? read(TOKENS)?.refresh,
    expires: Date.now() + json.expires_in * 1000,
  }));
}

// Finishes sign-in if Spotify just sent us back here.
export async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return;
  const pending = read(PENDING);
  localStorage.removeItem(PENDING);
  history.replaceState(null, '', redirectUri());
  if (q.has('error')) throw new Error('Spotify access was declined.');
  if (!pending || pending.state !== q.get('state')) throw new Error('That sign-in expired. Try again.');
  await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: redirectUri(), code_verifier: pending.verifier });
}

let refreshing = null;
async function accessToken(force) {
  const t = read(TOKENS);
  if (!t?.refresh) throw new SignedOut();
  if (!force && t.expires - Date.now() > 60000) return t.access;
  refreshing ??= tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh }).finally(() => { refreshing = null; });
  await refreshing;
  return read(TOKENS).access;
}

async function call(path, options = {}, retried = false) {
  const token = await accessToken(retried);
  const res = await fetch('https://api.spotify.com/v1/me/player' + path, {
    ...options, cache: 'no-store', signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    if (!retried) return call(path, options, true);
    localStorage.removeItem(TOKENS);
    throw new SignedOut();
  }
  if (res.status === 429) {
    const body = await res.json().catch(() => ({}));
    throw new Limited(Number(res.headers.get('Retry-After')) || 5, body.error?.reason === 'QUOTA_EXCEEDED');
  }
  return res;
}

export async function nowPlaying() {
  const sent = performance.now();
  const res = await call('/currently-playing');
  const at = (sent + performance.now()) / 2;
  if (res.status === 204) return null;
  if (res.status === 403) throw new Error('Spotify refused access. The account needs Premium and must be the one that made the Spotify app.');
  if (!res.ok) throw new Error(`Spotify ${res.status}`);
  const d = await res.json();
  if (d.currently_playing_type && d.currently_playing_type !== 'track') return { other: d.currently_playing_type };
  const item = d.item;
  if (!item) return null;
  const images = item.album?.images || [];
  return {
    playing: d.is_playing, progress: d.progress_ms || 0, at,
    track: {
      id: item.id || item.uri, title: item.name, artist: item.artists?.[0]?.name || '',
      artists: (item.artists || []).map(a => a.name).join(', '), album: item.album?.name || '',
      duration: item.duration_ms, url: item.external_urls?.spotify || null,
      art: images.find(i => i.width && i.width <= 300)?.url || images[0]?.url || null,
    },
  };
}

export async function seek(ms) {
  const res = await call(`/seek?position_ms=${Math.round(ms)}`, { method: 'PUT' });
  if (res.status === 404) throw new Error('Start the song in Spotify first.');
  if (!res.ok) throw new Error("Spotify wouldn't jump to that line.");
}
