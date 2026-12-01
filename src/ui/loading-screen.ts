/** Loading overlay (static markup in index.html, so it shows before any script runs). */
export const PLUGIN_LABEL: Readonly<Record<string, string>> = {
  'world-data': 'Generando el istmo…',
  'world-view': 'Construyendo la ciudad…',
  'world-physics': 'Preparando la física…',
  'sector-worlds': 'Cargando los otros sectores…',
  player: 'Despertando a Tito…',
  pedestrians: 'Soltando peatones…',
  'traffic-signals': 'Encendiendo los semáforos…',
};

export interface LoadingScreen {
  progress(done: number, total: number, plugin: string): void;
  done(): void;
}

export function loadingScreen(root: HTMLElement | null): LoadingScreen {
  const fill = root?.querySelector<HTMLElement>('.fill');
  const step = root?.querySelector<HTMLElement>('.step');
  return {
    progress(done, total, plugin) {
      if (fill) fill.style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
      if (step) step.textContent = PLUGIN_LABEL[plugin] ?? 'Cargando…';
    },
    done() {
      if (!root) return;
      if (fill) fill.style.width = '100%';
      root.style.opacity = '0';
      root.style.pointerEvents = 'none';
      setTimeout(() => root.remove(), 450);
    },
  };
}
