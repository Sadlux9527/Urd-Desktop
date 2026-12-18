import { useEffect, useId, useState, type ReactNode } from "react";
import { transport } from "../../bridge";
import { mcpKey, sameMcp } from "../../mcp";
import type { McpbCallResult, McpbToolDef } from "../../mcpb";

type Result = NonNullable<McpbCallResult["result"]>;
type CoreTool = McpbToolDef & { original: string };
type Field = { type?: string | string[]; description?: string };

function fieldsOf(schema: McpbToolDef["inputSchema"]) {
  const required = Array.isArray(schema?.required) ? schema.required : [];
  return Object.entries((schema?.properties ?? {}) as Record<string, Field>).map(([name, field]) => {
    const type = field?.type;
    const main = Array.isArray(type) ? type.find((t) => t !== "null") : type;
    return {
      name,
      required: required.includes(name),
      description: field?.description,
      type: Array.isArray(type) ? type.join(" | ") : type || "任意类型",
      value:
        main === "object"
          ? {}
          : main === "array"
            ? []
            : main === "boolean"
              ? false
              : main === "integer" || main === "number"
                ? 0
                : "",
    };
  });
}

function resultText(result: Result) {
  if (!Array.isArray(result?.content) || !result.content.length) return JSON.stringify(result, null, 2);
  return result.content
    .map((item) =>
      item &&
      typeof item === "object" &&
      "type" in item &&
      item.type === "text" &&
      "text" in item &&
      typeof item.text === "string"
        ? item.text
        : JSON.stringify(item, null, 2),
    )
    .join("\n");
}

export function McpToolTester({
  tools,
  call,
  children,
  busy,
}: {
  tools: McpbToolDef[];
  call: (name: string, args: Record<string, unknown>) => Promise<Result>;
  children?: ReactNode;
  busy?: boolean;
}) {
  const [selected, setSelected] = useState("");
  const tool = tools.find((t) => t.name === selected) ?? tools[0];
  // 参数跟着工具走：重新探测后选中的工具没了，换回新工具的模板
  const [draft, setDraft] = useState<{ tool: string; text: string }>();
  const [invalid, setInvalid] = useState(false);
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<{ text: string; error?: boolean }>();
  const errId = useId();
  const fields = fieldsOf(tool?.inputSchema);
  const raw =
    draft && draft.tool === tool?.name
      ? draft.text
      : JSON.stringify(Object.fromEntries(fields.filter((f) => f.required).map((f) => [f.name, f.value])), null, 2);
  const run = async () => {
    setOutput(undefined);
    let parsed;
    try {
      parsed = JSON.parse(raw.trim() || "{}");
    } catch {
      setInvalid(true);
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      setInvalid(true);
      return;
    }
    setRunning(true);
    try {
      const result = await call(tool.name, parsed);
      setOutput({ text: resultText(result), error: Boolean(result?.isError) });
    } catch (e) {
      setOutput({ text: `调用失败：${e instanceof Error ? e.message : String(e)}`, error: true });
    } finally {
      setRunning(false);
    }
  };
  return (
    <div className="mcp-tester">
      <div className="set-actions">
        {tool ? (
          <select
            className="set-sel"
            aria-label="工具"
            disabled={running || busy}
            value={tool.name}
            onChange={(e) => {
              setSelected(e.target.value);
              setDraft(undefined);
              setInvalid(false);
              setOutput(undefined);
            }}
          >
            {tools.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="set-d">没有可用工具</span>
        )}
        {children}
      </div>
      {tool && (
        <>
          {tool.description && <div className="set-t">{tool.description}</div>}
          {fields.length > 0 && (
            <div className="set-d">
              {fields.map((f) => (
                <div key={f.name}>
                  <code>{f.name}</code> · {f.type} · {f.required ? "必填" : "可选"}
                  {f.description && ` · ${f.description}`}
                </div>
              ))}
            </div>
          )}
          <textarea
            className="set-textarea"
            aria-label="工具参数 JSON"
            rows={4}
            value={raw}
            disabled={running}
            spellCheck={false}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errId : undefined}
            onChange={(e) => {
              setDraft({ tool: tool.name, text: e.target.value });
              setInvalid(false);
            }}
          />
          {invalid && (
            <span id={errId} className="mcp-st bad" role="alert">
              参数要是一个 JSON 对象（用 {"{ }"} 包起来），请检查后再试。
            </span>
          )}
          <button type="button" className="p-btn primary" disabled={running || busy} onClick={run}>
            {running ? "正在试调…" : "试调工具"}
          </button>
          {output && (
            <pre
              tabIndex={0}
              aria-label="试调结果"
              role={output.error ? "alert" : "status"}
              className={output.error ? "mcp-st bad" : ""}
            >
              {output.text}
            </pre>
          )}
        </>
      )}
    </div>
  );
}

export function ManualMcpTools({ id, name }: { id?: string; name: string }) {
  const [tools, setTools] = useState<McpbToolDef[]>();
  const [error, setError] = useState("");
  const server = mcpKey(name);
  useEffect(() => {
    let active = true;
    const prefix = `[${server} on the user's computer] `;
    transport
      .invoke<{ tools: CoreTool[] }>("test_mcp")
      .then(({ tools }) => {
        if (!active) return;
        setTools(
          tools
            .filter((t) => sameMcp(t.name.split("__", 1)[0], server))
            .map((t) => ({
              name: t.original,
              inputSchema: t.inputSchema,
              description: t.description.startsWith(prefix) ? t.description.slice(prefix.length) : t.description,
            })),
        );
      })
      .catch((e) => {
        if (active) setError(`读取工具失败：${e instanceof Error ? e.message : String(e)}`);
      });
    return () => {
      active = false;
    };
  }, [server]);
  if (error || !tools) {
    return (
      <div id={id} className="mcp-tester">
        {error ? (
          <span className="mcp-st bad" role="alert">
            {error}
          </span>
        ) : (
          <span className="set-d">正在读取工具…</span>
        )}
      </div>
    );
  }
  return (
    <div id={id} className="mcp-tester-wrap">
      <McpToolTester
        tools={tools}
        call={(tool, args) => transport.invoke<Result>("call_mcp", { server, tool, arguments: args })}
      />
    </div>
  );
}
