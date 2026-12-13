import { render } from "solid-js/web";
import "./index.css";
import { applyPrefs, loadPrefs } from "./prefs";
import App from "./App";
import { AppProvider } from "./store";

applyPrefs(loadPrefs());

render(() => <AppProvider><App /></AppProvider>, document.getElementById("root")!);
