import { Component, type ReactNode } from "react";
import i18n from "i18next";
function text(key: string, fallback: string): string {
  try {
    const value = i18n.t(key, { ns: "escalator" });
    return typeof value === "string" && value && value !== key
      ? value
      : fallback;
  } catch {
    return fallback;
  }
}
/** Replaces a crashed tree with a reload prompt. Nothing is reported to the server. */
export class RootErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main role="alert">
        <p>
          {text(
            "appError.message",
            "This screen failed to load. Reload the page.",
          )}
        </p>
        <button type="button" onClick={() => window.location.reload()}>
          {text("appError.reload", "Reload page")}
        </button>
      </main>
    );
  }
}
