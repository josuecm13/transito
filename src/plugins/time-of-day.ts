import type { GamePlugin } from '../ecs/plugin.ts';
import { TimeOfDayKey, type TimeOfDayControl } from './keys.ts';
import { parseTimeFlag } from '../sim/launch-flags.ts';
import { TIME_KEY, nextTime, resolveInitialTime, type TimeOfDay } from '../sim/time-of-day.ts';

function load(): unknown {
  try {
    return window.localStorage.getItem(TIME_KEY);
  } catch {
    return null;
  }
}

function save(time: TimeOfDay): void {
  try {
    window.localStorage.setItem(TIME_KEY, time);
  } catch {
    // storage blocked or full: the choice still applies for this session
  }
}

/** Owns the time of day: `?time=` flag, then the saved choice, then midday; the T key; applies it to the view. */
export const timeOfDay: GamePlugin = {
  name: 'time-of-day',
  setup(ctx) {
    // ?time= is a launch override: it is applied but not saved, so it does not replace the player's own choice.
    let time = resolveInitialTime(parseTimeFlag(window.location.search), load());
    ctx.view.setTimeOfDay(time, { animate: false });
    const control: TimeOfDayControl = {
      get time() {
        return time;
      },
      set(next) {
        time = next;
        ctx.view.setTimeOfDay(next);
        save(next);
      },
      cycle(dir = 1) {
        control.set(nextTime(time, dir));
      },
    };
    ctx.services.provide(TimeOfDayKey, control);

    let tWasDown = false;
    ctx.addSystem({
      name: 'time-of-day-input',
      phase: 'input',
      run(c) {
        const down = c.input.isDown('KeyT');
        if (down && !tWasDown) control.cycle();
        tWasDown = down;
      },
    });
  },
};
