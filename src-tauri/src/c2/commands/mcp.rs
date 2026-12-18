//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.

use c2ly_core::mcp::ServerConfig;
use serde_json::{json, Value};

/// This computer's MCP servers, offered to Claude (see c2ly_core::mcp).
#[tauri::command]
pub(crate) async fn set_mcp(servers: Vec<ServerConfig>, background: Option<bool>) {
    #[cfg(unix)]
    {
        // A settings edit must not be overtaken by a startup list waiting for PATH.
        static CONFIGURE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let guard = CONFIGURE.lock().await;
        if servers.iter().any(needs_shell_path) {
            let configure = async move {
                let _guard = guard;
                configure_stdio(servers).await;
            };
            if background.unwrap_or(false) {
                tauri::async_runtime::spawn(configure);
            } else {
                configure.await;
            }
            return;
        }
        c2ly_core::mcp::configure(servers).await;
    }
    #[cfg(not(unix))]
    {
        let _ = background;
        c2ly_core::mcp::configure(servers).await;
    }
}

#[cfg(unix)]
fn needs_shell_path(server: &ServerConfig) -> bool {
    server
        .command
        .as_ref()
        .is_some_and(|command| !command.trim().is_empty())
        && !server.env.contains_key("PATH")
}

/// The shell's PATH, then the directories the core adds to its own default: a PATH set
/// here replaces that default, and a program found there before must still be found.
#[cfg(unix)]
fn with_usual_dirs(path: &str) -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut dirs: Vec<String> = path
        .split(':')
        .filter(|d| !d.is_empty())
        .map(String::from)
        .collect();
    for dir in [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "~/.local/bin",
        "~/.cargo/bin",
        "~/.bun/bin",
        "~/.volta/bin",
        "/usr/bin",
        "/bin",
    ] {
        let dir = dir.replacen('~', &home, 1);
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs.join(":")
}

#[cfg(unix)]
async fn configure_stdio(mut servers: Vec<ServerConfig>) {
    if let Some(path) = crate::shell_path::get()
        .await
        .map(|path| with_usual_dirs(&path))
    {
        // This is the core's runtime copy, separate from mcp_prefs and the UI.
        for server in servers.iter_mut().filter(|server| needs_shell_path(server)) {
            server.env.insert("PATH".into(), path.clone());
        }
    }
    c2ly_core::mcp::configure(servers).await;
}

/// Start the configured MCP servers now and report their tools, or why one failed.
#[tauri::command]
pub(crate) async fn test_mcp() -> serde_json::Value {
    c2ly_core::mcp::list().await
}

fn call_params(server: &str, tool: &str, arguments: Value) -> (String, Value) {
    let arguments = if arguments.is_null() {
        json!({})
    } else {
        arguments
    };
    (format!("{server}__{tool}"), arguments)
}

#[tauri::command]
pub(crate) async fn call_mcp(
    server: String,
    tool: String,
    arguments: Value,
) -> Result<Value, String> {
    if server.is_empty() || tool.is_empty() {
        return Err("缺少服务器或工具名".into());
    }
    let (name, arguments) = call_params(&server, &tool, arguments);
    c2ly_core::mcp::call(&name, Some(&tool), arguments)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn mcp_status() -> serde_json::Value {
    c2ly_core::mcp::status()
}

/// Start one MCP server again now.
#[tauri::command]
pub(crate) async fn mcp_reconnect(name: String) -> serde_json::Value {
    c2ly_core::mcp::reconnect(&name).await
}

/// The MCP servers already set up in Claude Desktop and Claude Code on this computer.
#[tauri::command]
pub(crate) fn import_mcp() -> serde_json::Value {
    c2ly_core::mcp::import_official()
}

#[cfg(test)]
#[test]
fn mcp_call_preserves_original_tool_and_defaults_null_arguments() {
    assert_eq!(
        call_params("docs", "find.v2", json!(null)),
        ("docs__find.v2".to_owned(), json!({}))
    );
    let args = json!({"query": "hello"});
    assert_eq!(call_params("docs", "find", args.clone()).1, args);
}

#[cfg(all(test, unix))]
mod tests {
    use super::with_usual_dirs;

    #[test]
    fn shell_path_comes_first_and_the_cores_usual_dirs_are_kept_once() {
        let path = with_usual_dirs("/x/nvm/bin:/usr/bin::/opt/homebrew/bin");
        let dirs: Vec<_> = path.split(':').collect();
        assert_eq!(dirs[..3], ["/x/nvm/bin", "/usr/bin", "/opt/homebrew/bin"]);
        for dir in ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin", "/bin"] {
            assert_eq!(
                dirs.iter().filter(|d| **d == dir).count(),
                1,
                "{dir} in {path}"
            );
        }
    }
}
