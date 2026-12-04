import { useApp, type App } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import "./widget.css";

/**
 * The part every widget shares: connect to the host, receive the tool result and
 * the arguments the model called the tool with, follow the host's light or dark
 * theme, and call tools on the server through the host.
 *
 * Only standard MCP Apps APIs are used (`@modelcontextprotocol/ext-apps`), so the
 * same bundle runs in Claude and in ChatGPT.
 */

function applyTheme(theme: string | undefined) {
  if (theme === "light" || theme === "dark") {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }
}

export type Widget<T> = {
  app: App | null;
  /** The tool's structuredContent, or null until the result arrives. */
  data: T | null;
  /** The arguments the model called the tool with (filters, grouping, ...). */
  input: Record<string, unknown> | null;
  connectionError: Error | null;
};

export function useWidget<T>(name: string): Widget<T> {
  const [data, setData] = useState<T | null>(null);
  const [input, setInput] = useState<Record<string, unknown> | null>(null);

  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // Handlers are set before the connection opens, so no early message is missed.
    onAppCreated: (created) => {
      created.addEventListener("toolinput", (params) => setInput((params.arguments ?? null) as Record<string, unknown> | null));
      created.addEventListener("toolresult", (params) => {
        if (params.structuredContent) setData(params.structuredContent as T);
      });
      created.addEventListener("hostcontextchanged", (params) => applyTheme(params.theme));
      // The host may already know the theme before the first change event.
      applyTheme(created.getHostContext()?.theme);
    },
  });

  return { app, data, input, connectionError: error };
}

/** Calls a tool on this server through the host, and returns its structured result. */
export async function callTool<T>(
  app: App,
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) {
    const first = result.content?.[0];
    return { ok: false, message: first && first.type === "text" ? first.text : "The tool returned an error." };
  }
  return { ok: true, data: result.structuredContent as T };
}

export function Waiting({ error }: { error: Error | null }) {
  return (
    <p className="muted" role="status">
      {error ? `Could not connect to the host: ${error.message}` : "Waiting for data…"}
    </p>
  );
}

const money = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
export const formatMoney = (value: number) => money.format(value);
