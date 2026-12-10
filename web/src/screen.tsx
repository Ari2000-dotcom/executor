// One screen of the app, kept built and laid out while another is showing, so that switching is only a repaint.
// A screen that is not showing stops listening for new figures; it catches up just after it comes back.
import { createContext, useContext, useDeferredValue, type ReactNode } from "react";

const Shown = createContext(true);
/** Is the screen this is on the one being looked at? True outside any screen. */
export const useShown = () => useContext(Shown);
/** For code that is handed an element: is it really on the screen? */
export const onScreen = (el: HTMLElement | null | undefined) => !!el?.offsetParent && !el.closest(".screen.off");

export function Screen({ on, className = "", children }: { on: boolean; className?: string; children: ReactNode }) {
  // the screen appears at once; catching up on figures follows without holding it back
  const live = useDeferredValue(on);
  return (
    <div className={`screen ${on ? "" : "off"} ${className}`} inert={!on}>
      <Shown.Provider value={live}>{children}</Shown.Provider>
    </div>
  );
}
