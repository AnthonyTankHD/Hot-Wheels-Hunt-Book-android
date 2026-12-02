import { spaceQueryClient } from "./sdk-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";
import "./customize.generated.css";

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// Keep `<QueryClientProvider client={spaceQueryClient}>` wrapping the
// app, and keep BOTH the `hatch-space-root` class AND the
// `data-hatch-space-root` attribute on the outer div: the styles in
// theme.css select on `.hatch-space-root[data-hatch-space-root]` to
// apply mobile safe-area insets (notches, gesture bars, etc.) and
// correct viewport sizing — dropping either breaks layout silently.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <App />
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
