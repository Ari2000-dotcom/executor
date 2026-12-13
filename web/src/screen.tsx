// One screen of the app, kept built and laid out while another is showing, so that switching is only a repaint.
// A screen that is not showing stops listening for new figures; it catches up just after it comes back.
import { createContext, useContext, type Accessor, type JSX } from "solid-js";

const Shown = createContext<Accessor<boolean>>(() => true);
/** Is the screen this is on the one being looked at? True outside any screen. */
export const useShown = () => useContext(Shown);
/** For code that is handed an element: is it really on the screen? */
export const onScreen = (el: HTMLElement | null | undefined) => !!el?.offsetParent && !el.closest(".screen.off");

export function Screen(props: { on: boolean; class?: string; children: JSX.Element }) {
  return (
    <div class={`screen ${props.on ? "" : "off"} ${props.class ?? ""}`} inert={!props.on}>
      <Shown.Provider value={() => props.on}>{props.children}</Shown.Provider>
    </div>
  );
}
