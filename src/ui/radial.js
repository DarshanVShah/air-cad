import { icon } from './icons.js';

/**
 * Marking-style radial menu that works with hands and mouse.
 * Hands: middle-pinch opens it, flick toward an item and release to choose.
 * Releasing in the centre keeps it open ("sticky"); then a quick index pinch on an item picks it.
 */
export class RadialMenu {
  constructor(root) {
    this.root = root;
    this.open = false;
    this.items = [];
    this.stack = [];
    this.hovered = -1;
    this.cx = 0;
    this.cy = 0;
    root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  show(x, y, menu) {
    const pad = 170;
    this.cx = Math.min(Math.max(x, pad), window.innerWidth - pad);
    this.cy = Math.min(Math.max(y, pad), window.innerHeight - pad);
    this.stack = [];
    this.#render(menu);
    this.open = true;
    this.root.classList.add('open');
  }

  close() {
    this.open = false;
    this.hovered = -1;
    this.root.classList.remove('open');
  }

  #render(menu) {
    this.menu = menu;
    this.items = menu.items.filter(Boolean);
    const n = this.items.length;
    const R = Math.max(105, n * 17);
    this.R = R;
    // keep the whole ring on screen (sub-menus can be bigger than their parent)
    const pad = R + 52;
    this.cx = Math.min(Math.max(this.cx, pad), window.innerWidth - pad);
    this.cy = Math.min(Math.max(this.cy, pad), window.innerHeight - pad);
    this.root.style.left = `${this.cx}px`;
    this.root.style.top = `${this.cy}px`;
    const back = this.stack.length > 0;
    let html = `
      <svg class="radial-ring" width="${(R + 70) * 2}" height="${(R + 70) * 2}" viewBox="${-R - 70} ${-R - 70} ${(R + 70) * 2} ${(R + 70) * 2}">
        <circle r="${R}" class="ring-main"/>
        <circle r="${R + 46}" class="ring-outer"/>
        <circle r="44" class="ring-hub"/>
      </svg>
      <button class="radial-hub ht" data-hub>${back ? icon('back', 18) : ''}<span>${menu.title ?? 'MENU'}</span></button>`;
    this.items.forEach((it, i) => {
      const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
      const x = Math.cos(a) * R, y = Math.sin(a) * R;
      html += `<button class="radial-item ht${it.disabled ? ' disabled' : ''}${it.active ? ' active' : ''}${it.submenu ? ' has-sub' : ''}" data-i="${i}"
        style="--x:${x}px; --y:${y}px; --d:${i * 22}ms">
        ${icon(it.icon ?? 'sparkle', 24)}<span>${it.label}</span></button>`;
    });
    this.root.innerHTML = html;
    this.root.querySelectorAll('.radial-item').forEach((el) => {
      el.addEventListener('click', (e) => { e.stopPropagation(); this.select(+el.dataset.i); });
    });
    this.root.querySelector('[data-hub]').addEventListener('click', (e) => { e.stopPropagation(); this.back(); });
    this.root.classList.remove('pop');
    void this.root.offsetWidth;
    this.root.classList.add('pop');
  }

  /** Track a pointer (hand or mouse); returns the hovered index or -1. */
  hover(x, y) {
    if (!this.open) return -1;
    const dx = x - this.cx, dy = y - this.cy;
    const d = Math.hypot(dx, dy);
    let idx = -1;
    const n = this.items.length;
    // hysteresis: once an item is lit, keep it until the pointer is clearly in another slice
    const holding = this.hovered >= 0;
    if (d > (holding ? 36 : 52) && d < this.R + 160 && n) {
      let a = Math.atan2(dy, dx) + Math.PI / 2;
      if (a < 0) a += Math.PI * 2;
      const sector = (Math.PI * 2) / n;
      idx = Math.round(a / sector) % n;
      if (holding && idx !== this.hovered) {
        let diff = Math.abs(a - this.hovered * sector) % (Math.PI * 2);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        if (diff < sector * 0.5 + Math.min(0.2, sector * 0.25)) idx = this.hovered;
      }
      if (this.items[idx]?.disabled) idx = -1;
    }
    if (idx !== this.hovered) {
      this.hovered = idx;
      this.root.querySelectorAll('.radial-item').forEach((el) => el.classList.toggle('hot', +el.dataset.i === idx));
    }
    return idx;
  }

  /** End of a middle-pinch gesture. */
  release(x, y) {
    const i = this.hover(x, y);
    if (i >= 0) this.select(i);
  }

  /** Index-pinch tap while the menu is sticky. */
  tap(x, y) {
    const i = this.hover(x, y);
    const d = Math.hypot(x - this.cx, y - this.cy);
    if (i >= 0) this.select(i);
    else if (d <= 48) this.back();
    else this.close();
  }

  back() {
    if (this.stack.length) this.#render(this.stack.pop());
    else this.close();
  }

  select(i) {
    const it = this.items[i];
    if (!it || it.disabled) return;
    if (it.submenu) {
      this.stack.push(this.menu);
      this.#render(it.submenu());
      this.hovered = -1;
      return;
    }
    this.close();
    it.action?.();
  }
}
