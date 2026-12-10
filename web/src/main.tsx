import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./index.css";
import { applyPrefs, loadPrefs } from "./prefs";
import App from "./App";
import { AppProvider } from "./store";

applyPrefs(loadPrefs());
const qc = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 1500 } } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <AppProvider>
        <App />
      </AppProvider>
    </QueryClientProvider>
  </StrictMode>,
);
