import * as spotify from './spotify.js';
import { findLyrics, activeIndex } from './lyrics.js';
import { coverColors, FALLBACK } from './colors.js';

const $ = id => document.getElementById(id);
const pane = $('lyrics'), notice = $('notice');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const LEAD = 180; // start moving just before the line is sung, so it lands on time

let track = null, lines = [], els = [], current = -2;
let clock = { progress: 0, at: 0, playing: false };
let ignoreUntil = 0, browsingUntil = 0, timer = 0, polling = false, frame = 0, idle = 0;
const cache = new Map();

const position = () => {
  const ms = clock.progress + (clock.playing ? performance.now() - clock.at : 0);
  return track ? Math.min(ms, track.duration) : ms;
};

// ---------- messages ----------
function say(title, body = '', action, quiet) {
  notice.hidden = !title;
  if (!title) return;
  // A list is set like lyrics, with the second line lit.
  notice.querySelector('h1').replaceChildren(...(Array.isArray(title)
    ? title.map((t, i) => Object.assign(document.createElement('span'), { textContent: t, className: i === 1 ? 'lit' : '' })) : [title]));
  notice.querySelector('p').textContent = body;
  notice.querySelectorAll('button').forEach((b, i) => {
    const a = i ? quiet : action;
    b.hidden = !a;
    if (a) { b.textContent = a[0]; b.onclick = a[1]; }
  });
}
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3500);
}

// ---------- drawing ----------
function paint(colors) {
  const wash = document.createElement('div');
  wash.className = 'wash';
  ['--a', '--b', '--c', '--d'].forEach((k, i) => wash.style.setProperty(k, colors[i]));
  wash.append(...[0, 1, 2].map(() => document.createElement('i')));
  $('backdrop').append(wash);
  setTimeout(() => { while (wash.previousSibling) wash.previousSibling.remove(); }, 1700);
}

function clear() {
  lines = []; els = []; current = -2;
  pane.replaceChildren();
  pane.className = '';
  pane.scrollTop = 0;
}

// Spaces stay outside the spans. Only whole words may lift: a lone syllable or a CJK character
// has to stay inline, or lines could break in the wrong place.
function wordNodes(w, i, all) {
  const [, before, text, after] = w.text.match(/^(\s*)([^]*?)(\s*)$/);
  const starts = i === 0 || before || /\s$/.test(all[i - 1].text);
  const ends = i === all.length - 1 || after || /^\s/.test(all[i + 1].text);
  const span = document.createElement('span');
  span.className = starts && ends ? 'word whole' : 'word';
  span.textContent = text;
  return [before, span, after];
}

// 0 to 1: swells as a word is sung, then fades. Long held words glow the most.
function glow(w, now) {
  const length = Math.max(1, w.end - w.start), since = now - w.start;
  const swell = Math.min(1, since / Math.min(length, 450)), fade = 1 - Math.max(0, now - w.end) / 550;
  if (since <= 0 || fade <= 0) return 0;
  const ease = x => x * x * (3 - 2 * x);
  return ease(swell) * ease(fade) * Math.max(0.35, Math.min(1, length / 1000));
}

function render(result) {
  clear();
  if (result.kind === 'none') return say('No lyrics for this one', "It isn't in the lyrics database yet. The next song will load by itself.");
  if (result.kind === 'instrumental') return say('Instrumental', 'No words in this one. Enjoy it.');
  say('');
  pane.className = result.kind;
  if (result.kind === 'plain') {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = "These lyrics aren't timed, so scroll along yourself.";
    pane.append(note, ...result.lines.map(l => Object.assign(document.createElement('p'), { textContent: l.text })));
    return;
  }
  lines = result.lines;
  els = lines.map(l => {
    if (l.gap) {
      const g = document.createElement('div');
      g.className = 'gap';
      g.append(...[0, 1, 2].map(() => document.createElement('i')));
      return g;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'line';
    const inner = document.createElement('span');
    if (l.words) inner.append(...l.words.flatMap(wordNodes));
    else inner.textContent = l.text;
    b.append(inner);
    b.onclick = () => jump(l.start);
    return b;
  });
  pane.append(...els);
}

// Jump the scroll position, then let each line glide into place a beat after the one above it.
function follow(index, animate) {
  const el = els[Math.max(index, 0)];
  if (!el) return;
  const before = pane.scrollTop;
  pane.scrollTop = el.offsetTop - pane.offsetTop - pane.clientHeight * 0.14;
  const delta = pane.scrollTop - before;
  if (!animate || calm.matches || Math.abs(delta) < 1 || Math.abs(delta) > pane.clientHeight) return;
  for (let i = Math.max(0, index - 4); i < Math.min(els.length, index + 10); i++) {
    els[i].animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
      duration: 650, delay: Math.max(0, i - index + 1) * 38, easing: 'cubic-bezier(.3, 0, .1, 1)', fill: 'backwards', composite: 'add',
    });
  }
}

function setCurrent(index) {
  const animate = current !== -2;
  els[current]?.classList.remove('on');
  current = index;
  els[index]?.classList.add('on');
  els[index]?.setAttribute('aria-current', 'true');
  els.forEach((el, i) => {
    if (i !== index) el.removeAttribute('aria-current');
    el.style.setProperty('--blur', `${Math.min(Math.abs(i - Math.max(index, 0)) * 0.8, 4)}px`);
  });
  if (performance.now() > browsingUntil) follow(index, animate);
}

function tick() {
  frame = requestAnimationFrame(tick);
  if (!lines.length) return;
  const now = position();
  const index = activeIndex(lines, now + LEAD);
  if (index !== current) setCurrent(index);
  if (browsingUntil && performance.now() > browsingUntil) {
    browsingUntil = 0;
    pane.classList.remove('browsing');
    follow(current, true);
  }
  const line = lines[current];
  if (line?.words) {
    const spans = els[current].firstChild.children;
    line.words.forEach((w, i) => {
      const p = Math.max(0, Math.min(1, (now - w.start) / Math.max(1, w.end - w.start)));
      spans[i].style.setProperty('--p', (p * 116 - 8).toFixed(1));
      const g = glow(w, now).toFixed(2);
      spans[i].style.setProperty('--g', g);
      spans[i].classList.toggle('lit', g > 0);
    });
  } else if (line?.gap) {
    const p = (now - line.start) / (line.end - line.start) * 3;
    [...els[current].children].forEach((dot, i) => dot.style.setProperty('--p', Math.max(0, Math.min(1, p - i)).toFixed(2)));
  }
}

const browse = () => { if (lines.length) { browsingUntil = performance.now() + 3500; pane.classList.add('browsing'); } };
pane.addEventListener('touchmove', browse, { passive: true });
pane.addEventListener('wheel', browse, { passive: true });

async function jump(ms) {
  const old = clock;
  browsingUntil = 0;
  pane.classList.remove('browsing');
  clock = { ...clock, progress: ms, at: performance.now() };
  ignoreUntil = performance.now() + 1500; // Spotify reports the old spot for a moment
  try { await spotify.seek(ms); schedule(1600); }
  catch (e) {
    clock = old; ignoreUntil = 0;
    if (e instanceof spotify.SignedOut) return welcome();
    toast(e instanceof spotify.Limited || e.name !== 'Error' ? "Couldn't jump there. Try again in a moment." : e.message);
  }
}

// ---------- keeping up with Spotify ----------
async function changeTrack(next) {
  track = next;
  clear();
  $('song').hidden = false;
  $('title').textContent = next.title;
  $('artist').textContent = next.artists;
  if (next.url) $('song').href = next.url; else $('song').removeAttribute('href');
  $('art').style.visibility = next.art ? '' : 'hidden';
  if (next.art) $('art').src = next.art;
  coverColors(next.art).then(c => { if (track === next) paint(c); });
  loadLyrics(next);
}

async function loadLyrics(wanted) {
  say('');
  const slow = setTimeout(() => { if (track === wanted) say('Finding lyrics…'); }, 600);
  try {
    const result = cache.get(wanted.id) || await findLyrics(wanted);
    cache.set(wanted.id, result);
    if (track === wanted) render(result);
  } catch {
    if (track === wanted) say("Couldn't load lyrics", 'The lyrics database didn’t answer.', ['Try again', () => loadLyrics(wanted)]);
  } finally { clearTimeout(slow); }
}

function nothing(title, body) {
  track = null;
  clear();
  $('song').hidden = true;
  say(title, body);
}

function schedule(ms) { clearTimeout(timer); timer = setTimeout(poll, ms); }

async function poll() {
  if (polling || document.hidden) return;
  polling = true;
  let wait = 4000;
  const asked = performance.now();
  try {
    const now = await spotify.nowPlaying();
    if (asked < ignoreUntil) wait = 1500;
    else if (!now || now.other) {
      if (now?.other === 'episode') nothing('Podcast playing', 'Lyrics come back with the next song.');
      else if (now?.other === 'ad') nothing('Ad break', 'Lyrics come back with the next song.');
      else nothing(['It’s quiet in here', 'Play something in Spotify', 'and the words show up']);
      clock.playing = false;
      wait = Math.min(5000 + 1000 * idle++, 15000);
    } else {
      const same = track?.id === now.track.id;
      if (!same) await changeTrack(now.track);
      const drift = now.progress + (now.playing ? performance.now() - now.at : 0) - position();
      // Small differences are network jitter: ease toward them instead of jerking the lyrics.
      const steady = same && now.playing && clock.playing && Math.abs(drift) < 350;
      clock = steady ? { ...clock, progress: clock.progress + drift * 0.3 } : { progress: now.progress, at: now.at, playing: now.playing };
      if (now.playing) {
        idle = 0;
        wait = Math.min(4000, Math.max(700, track.duration - position() + 400));
      } else wait = Math.min(5000 + 1000 * idle++, 15000);
    }
    document.body.classList.toggle('paused', !clock.playing);
    keepAwake(clock.playing);
  } catch (e) {
    if (e instanceof spotify.SignedOut) { polling = false; return welcome(); }
    if (e instanceof spotify.Limited) {
      wait = e.seconds * 1000 + 500;
      if (e.quota || e.seconds > 20) toast(`Spotify's request limit was reached. Trying again in ${Math.ceil(e.seconds / 60)} min.`);
    } else {
      wait = 8000;
      if (!track) say("Can't reach Spotify", e.name === 'Error' ? e.message : 'Check your connection. Still trying.');
    }
  }
  polling = false;
  schedule(Math.min(wait, 2 ** 31 - 1));
}

let lock = null;
async function keepAwake(on) {
  try {
    if (on && (!lock || lock.released)) lock = await navigator.wakeLock?.request('screen');
    else if (!on && lock) { await lock.release(); lock = null; }
  } catch { /* not supported or low battery */ }
}

document.addEventListener('visibilitychange', () => {
  clearTimeout(timer);
  cancelAnimationFrame(frame);
  if (!document.hidden && spotify.isSignedIn()) { idle = 0; tick(); poll(); }
});
addEventListener('resize', () => { if (lines.length) follow(current, false); });

// ---------- start ----------
const HELLO = ['Play a song', 'Read the words', 'Sing it badly'];
function welcome(error) {
  clearTimeout(timer);
  nothing('', '');
  const connect = ['Connect Spotify', () => spotify.signIn()];
  if (!spotify.isConfigured()) return say('Almost ready', 'The Spotify Client ID still needs to be added to config.js.');
  const iPhone = /iPhone|iPad/.test(navigator.userAgent), installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (iPhone && !installed && !error) {
    return say(['Tap Share', 'Add to Home Screen', 'then open it from there'], '', null, ['Use it in the browser instead', () => { say(HELLO, '', connect); }]);
  }
  say(error ? "That didn't work" : HELLO, error || '', connect);
}

paint(FALLBACK);
let failure = '';
try { await spotify.handleRedirect(); } catch (e) { failure = e.message || 'Try connecting again.'; }
if (spotify.isSignedIn()) { say('Checking Spotify…'); tick(); poll(); } else welcome(failure);
// Signing in mid-session always reloads the page, so nothing else needs to start the loop.
