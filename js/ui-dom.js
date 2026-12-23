// A very small keyed DOM renderer. Elements survive between renders (focus, scroll, running
// animations), strings always become text nodes, and there is no way to inject markup.
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'g', 'circle', 'rect', 'line', 'use', 'ellipse', 'polygon', 'polyline', 'defs']);
const AS_PROPERTY = new Set(['value', 'checked', 'disabled', 'selected', 'readOnly', 'open', 'indeterminate']);

const flat = (kids, out = []) => {
  for (const k of kids) {
    if (Array.isArray(k)) flat(k, out);
    else if (k !== null && k !== undefined && k !== false && k !== true && k !== '') out.push(k);
  }
  return out;
};

/** h('button', { class, key, onclick, style: {'--n': 3}, mount(el), leave(el) }, ...children) */
export function h(tag, props, ...kids) {
  return { tag, props: props || {}, key: props?.key, kids: flat(kids) };
}

function handle(ev) {
  const fn = ev.currentTarget._on?.[ev.type];
  if (fn) fn(ev);
}

function setProps(el, next, prev) {
  for (const name in prev) if (!(name in next)) setProp(el, name, null, prev[name]);
  for (const name in next) if (next[name] !== prev[name] || name === 'value' || name === 'checked') setProp(el, name, next[name], prev[name]);
}

function setProp(el, name, value, old) {
  if (name === 'key' || name === 'mount' || name === 'leave') return;
  if (name.startsWith('on')) {
    const type = name.slice(2);
    el._on ||= {};
    if (value && !el._on[type]) el.addEventListener(type, handle);
    if (!value && el._on[type]) el.removeEventListener(type, handle);
    el._on[type] = value || undefined;
  } else if (name === 'class') {
    el.setAttribute('class', value || '');
  } else if (name === 'style') {
    for (const k in old || {}) if (!value || !(k in value)) el.style.removeProperty(k);
    for (const k in value || {}) if (!old || old[k] !== value[k]) el.style.setProperty(k, value[k]);
  } else if (AS_PROPERTY.has(name)) {
    const v = value ?? (name === 'value' ? '' : false);
    if (el[name] !== v) el[name] = v;
  } else if (value === null || value === undefined || value === false) {
    el.removeAttribute(name);
  } else {
    el.setAttribute(name, value === true ? '' : value);
  }
}

let mounts = [];

function create(v) {
  if (typeof v !== 'object') return document.createTextNode(String(v));
  const el = SVG_TAGS.has(v.tag) ? document.createElementNS(SVG_NS, v.tag) : document.createElement(v.tag);
  el._v = v;
  children(el, v.kids);
  setProps(el, v.props, {});
  if (v.props.mount) mounts.push([v.props.mount, el]);
  return el;
}

function children(parent, kids) {
  const old = parent._kids || [];
  const pool = new Map();
  for (const o of old) pool.set(o.id, o);
  const counts = {}, taken = new Set();
  const next = kids.map(v => {
    const isEl = typeof v === 'object';
    const tag = isEl ? v.tag : '#';
    let id;
    if (isEl && v.key !== undefined && v.key !== null) id = `${tag}|${v.key}`;
    else { counts[tag] = (counts[tag] || 0) + 1; id = `${tag}#${counts[tag]}`; }
    while (taken.has(id)) id += '+'; // a repeated key must not claim the same element twice
    taken.add(id);
    const hit = pool.get(id);
    if (!hit) return { id, v, node: null };
    pool.delete(id);
    const node = hit.node;
    if (!isEl) { if (node.data !== String(v)) node.data = String(v); }
    else { const prev = node._v; node._v = v; children(node, v.kids); setProps(node, v.props, prev.props); }
    return { id, v, node };
  });
  for (const o of pool.values()) {
    if (o.v.props?.leave && o.node.isConnected) o.v.props.leave(o.node);
    o.node.remove();
  }
  // Only nodes that are out of place move: moving restarts CSS animations and drops focus.
  let at = parent.firstChild;
  for (const n of next) {
    n.node ||= create(n.v);
    if (n.node === at) at = at.nextSibling;
    else parent.insertBefore(n.node, at);
  }
  parent._kids = next;
}

/** Render children into a host element. Nodes with the `flip` prop glide to their new layout position. */
export function render(host, ...kids) {
  const before = new Map();
  if (motionOk()) for (const el of host.querySelectorAll('[data-flip]')) before.set(el, [el.offsetLeft, el.offsetTop]);
  children(host, flat(kids));
  const run = mounts; mounts = [];
  for (const [fn, el] of run) fn(el);
  const moved = [];
  for (const [el, [x, y]] of before) {
    if (!el.isConnected) continue;
    const dx = x - el.offsetLeft, dy = y - el.offsetTop;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved.push([el, dx, dy]);
  }
  for (const [el, dx, dy] of moved) animate(el, [{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 320 });
}

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
export const motionOk = () => !reduced.matches && !document.hidden;

export function animate(el, frames, opts = {}) {
  if (!motionOk() || !el.animate) return null;
  return el.animate(frames, { duration: 300, easing: 'cubic-bezier(.2,.8,.25,1)', fill: 'backwards', ...opts });
}

/** Fly a copy of an element away on the effects layer; the original can be removed at once. */
export function flyOut(el, to, opts = {}) {
  if (!motionOk()) return;
  const layer = document.getElementById('fx');
  const r = el.getBoundingClientRect();
  if (!layer || !r.width) return;
  const w = el.offsetWidth, hgt = el.offsetHeight;
  const ghost = el.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.classList.add('ghost');
  const cs = getComputedStyle(el);
  for (const k of ['--n', '--i', '--cw', '--ch', '--step', '--fan', '--text']) ghost.style.setProperty(k, cs.getPropertyValue(k));
  Object.assign(ghost.style, {
    position: 'fixed', margin: '0', left: `${r.left + (r.width - w) / 2}px`, top: `${r.top + (r.height - hgt) / 2}px`,
    width: `${w}px`, height: `${hgt}px`,
  });
  layer.append(ghost);
  const t = to?.getBoundingClientRect?.();
  const dx = t ? t.left + t.width / 2 - (r.left + r.width / 2) : (opts.dx || 0);
  const dy = t ? t.top + t.height / 2 - (r.top + r.height / 2) : (opts.dy || -80);
  const a = animate(ghost, [
    { translate: '0 0', rotate: '0deg', scale: 1, opacity: 1 },
    { opacity: 1, offset: 0.7 },
    { translate: `${dx}px ${dy}px`, rotate: `${opts.spin ?? 24}deg`, scale: opts.scale ?? 0.55, opacity: 0 },
  ], { duration: opts.duration || 480, delay: opts.delay || 0, easing: 'cubic-bezier(.45,.05,.55,.95)' });
  if (a) a.onfinish = a.oncancel = () => ghost.remove(); else ghost.remove();
  setTimeout(() => ghost.remove(), 2500);
}

export const cx = (...a) => a.filter(Boolean).join(' ');
