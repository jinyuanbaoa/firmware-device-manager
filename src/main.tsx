import React, { Component, type ErrorInfo, type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { invoke } from "@tauri-apps/api/core";

function reportStartup(event: string) {
  void invoke("startup_event", { event }).catch(() => {});
}

reportStartup("frontend_started");

function StartupReady() {
  React.useEffect(() => {
    const frame = requestAnimationFrame(() => reportStartup("frontend_ready"));
    return () => cancelAnimationFrame(frame);
  }, []);
  return null;
}

type AppErrorBoundaryState = { error: Error | null };

class AppErrorBoundary extends Component<{ children: ReactNode }, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportStartup("render_error");
    console.error("Application render failed", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <main className="startupError" role="alert">
        <h1>页面加载失败</h1>
        <p>应用遇到了临时错误，请重新加载。若问题持续出现，请记录下方信息。</p>
        <pre>{this.state.error.message || "Unknown error"}</pre>
        <button type="button" onClick={() => window.location.reload()}>重新加载</button>
      </main>
    );
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("Application root element is missing");

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
      <StartupReady />
    </AppErrorBoundary>
  </React.StrictMode>,
);
