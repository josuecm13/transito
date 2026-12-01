import type { GamePlugin } from '../ecs/plugin.ts';
import type { Screen } from '../ui/screens.ts';
import { parseFeatureFlag } from '../sim/launch-flags.ts';
import { ScreensKey } from './keys.ts';

export const MAIN_MENU_ID = 'main-menu';

/** Opens on a fresh load (the game is paused behind it); `?menu=off` skips it. Esc does nothing here: Jugar starts. */
export const mainMenu: GamePlugin = {
  name: 'main-menu',
  dependsOn: ['screens', 'pause-menu'],
  setup(ctx) {
    const screens = ctx.services.get(ScreensKey);
    const entries = [
      { label: 'Jugar', action: () => screens.closeAll() },
      { label: 'Ajustes', action: () => screens.open('settings') },
      { label: 'Controles', action: () => screens.open('controls') },
    ];
    let selected = 0;
    let rows: HTMLElement[] = [];
    const paint = (): void => rows.forEach((r, i) => (r.style.background = i === selected ? 'rgba(255,255,255,.22)' : 'transparent'));
    const menu: Screen = {
      id: MAIN_MENU_ID,
      title: 'TRÁNSITO',
      mount(root) {
        root.style.background = 'rgba(0,0,0,.72)';
        const box = document.createElement('div');
        box.style.cssText = 'min-width:320px;text-align:center';
        const h = document.createElement('div');
        h.textContent = this.title;
        h.style.cssText = 'font-size:64px;letter-spacing:.3em;margin:0 0 28px 0.3em';
        box.append(h);
        selected = 0;
        rows = entries.map((e, i) => {
          const row = document.createElement('div');
          row.textContent = e.label;
          row.style.cssText = 'padding:10px 14px;border-radius:4px;cursor:pointer;margin:4px 0;font-size:24px';
          row.addEventListener('mouseenter', () => {
            selected = i;
            paint();
          });
          row.addEventListener('click', () => e.action());
          box.append(row);
          return row;
        });
        root.append(box);
        paint();
      },
      unmount() {
        rows = [];
      },
      onKey(e) {
        if (e.code === 'Escape') return true; // there is no game behind the main menu to return to
        if (e.code === 'ArrowDown') selected = (selected + 1) % entries.length;
        else if (e.code === 'ArrowUp') selected = (selected - 1 + entries.length) % entries.length;
        else if (e.code === 'Enter' || e.code === 'NumpadEnter') entries[selected]?.action();
        else return false;
        paint();
        return true;
      },
    };
    screens.register(menu);
    if (parseFeatureFlag(window.location.search, 'menu')) screens.open(MAIN_MENU_ID);
  },
};
