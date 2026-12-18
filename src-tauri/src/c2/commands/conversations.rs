//! Adapted from c2lycloud/c2-cloud-client 162274b, apps/desktop/src-tauri/src/main.rs.
//! Apache-2.0, Copyright 2026 The C2 Cloud authors.
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// Conversations that moved to this computer: one file each, in the official app's own
/// folder (both programs read the same ones), one folder per account. For a moved
/// conversation this file is the only copy, so it is written under another name, synced,
/// and only then given its name; nothing here removes one unless asked for that very one.
fn conv_dir(app: &AppHandle, account: &str) -> Result<PathBuf, String> {
    let plain = |s: &str| {
        !s.is_empty()
            && s.len() <= 64
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    };
    if !plain(account) {
        return Err("no account to keep conversations for".into());
    }
    Ok(app
        .path()
        .data_dir()
        .map_err(|e| e.to_string())?
        .join("com.c2ly.cloud")
        .join("conversations")
        .join(account))
}

fn conv_id_ok(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn conv_path(app: &AppHandle, account: &str, id: &str) -> Result<PathBuf, String> {
    if !conv_id_ok(id) {
        return Err("not a conversation".into());
    }
    Ok(conv_dir(app, account)?.join(format!("{id}.c2conv")))
}

/// The SHA-256 and the size of what a file holds on disk now.
fn disk_digest(path: &std::path::Path) -> Result<serde_json::Value, String> {
    use sha2::Digest;
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut sha = sha2::Sha256::new();
    let size = std::io::copy(&mut f, &mut sha).map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "digest": format!("{:x}", sha.finalize()), "size": size }))
}

/// Start receiving a conversation's package.
#[tauri::command]
pub(crate) fn conv_begin(app: AppHandle, account: String, id: String) -> Result<(), String> {
    begin_archive(&conv_path(&app, &account, &id)?)
}
fn begin_archive(to: &std::path::Path) -> Result<(), String> {
    let dir = to.parent().ok_or("not a conversation")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        o.mode(0o600);
    }
    o.open(to.with_extension("part"))
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// The next part of the package (base64, at most 1 MB): the bytes written so far.
#[tauri::command]
pub(crate) fn conv_write(
    app: AppHandle,
    account: String,
    id: String,
    data: String,
) -> Result<u64, String> {
    write_archive(&conv_path(&app, &account, &id)?, &data)
}
fn write_archive(to: &std::path::Path, data: &str) -> Result<u64, String> {
    use base64::Engine as _;
    use std::io::Write;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 1 << 20 {
        return Err("a part is at most 1 MB".into());
    }
    let mut f = std::fs::OpenOptions::new()
        .append(true)
        .open(to.with_extension("part"))
        .map_err(|e| e.to_string())?;
    f.write_all(&bytes).map_err(|e| e.to_string())?;
    f.metadata().map(|m| m.len()).map_err(|e| e.to_string())
}

/// The package is whole (`ok`): it is synced to disk, takes its name, and what the disk
/// then holds is hashed: that SHA-256, not what passed through memory, is what the
/// server is told. Otherwise what was written is removed.
#[tauri::command]
pub(crate) async fn conv_end(
    app: AppHandle,
    account: String,
    id: String,
    ok: bool,
) -> Result<serde_json::Value, String> {
    let to = conv_path(&app, &account, &id)?;
    tauri::async_runtime::spawn_blocking(move || end_archive(&to, ok))
        .await
        .map_err(|e| e.to_string())?
}
fn end_archive(to: &std::path::Path, ok: bool) -> Result<serde_json::Value, String> {
    let part = to.with_extension("part");
    if !ok {
        let _ = std::fs::remove_file(&part);
        return Ok(serde_json::Value::Null);
    }
    // Windows flushes a file only through a handle that may write it.
    std::fs::OpenOptions::new()
        .append(true)
        .open(&part)
        .and_then(|f| f.sync_all())
        .and_then(|()| std::fs::rename(&part, to))
        .map_err(|e| e.to_string())?;
    #[cfg(unix)]
    if let Some(dir) = to.parent() {
        let _ = std::fs::File::open(dir).and_then(|d| d.sync_all()); // the new name itself, on disk
    }
    disk_digest(to)
}

/// The SHA-256 and size of a conversation kept on this computer, read from disk.
#[tauri::command]
pub(crate) async fn conv_digest(
    app: AppHandle,
    account: String,
    id: String,
) -> Result<serde_json::Value, String> {
    let path = conv_path(&app, &account, &id)?;
    tauri::async_runtime::spawn_blocking(move || disk_digest(&path))
        .await
        .map_err(|e| e.to_string())?
}

/// A part of a conversation's package (base64, at most 1 MB), to send it back.
#[tauri::command]
pub(crate) fn conv_read(
    app: AppHandle,
    account: String,
    id: String,
    offset: u64,
    len: u64,
) -> Result<String, String> {
    use base64::Engine as _;
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(conv_path(&app, &account, &id)?).map_err(|e| e.to_string())?;
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    f.take(len.min(1 << 20))
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&buf))
}

/// Remove one conversation from this computer (it is on the server again, or the owner
/// deleted it).
#[tauri::command]
pub(crate) fn conv_remove(app: AppHandle, account: String, id: String) -> Result<(), String> {
    let path = conv_path(&app, &account, &id)?;
    let _ = std::fs::remove_file(path.with_extension("part"));
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}
/// The account was brought here from another server and has a new id: the conversations
/// this computer keeps under its former id (`from`, named by the server in `usage.former`)
/// are put under the new one (`account`), so they can be sent back to this server. The
/// official app does the same on the same folder (8099b15). How many moved.
#[tauri::command]
pub(crate) fn conv_adopt(app: AppHandle, account: String, from: String) -> Result<u64, String> {
    if !former_ok(&account, &from) {
        return Err("not a former account".into());
    }
    adopt_archives(&conv_dir(&app, &from)?, &conv_dir(&app, &account)?)
}
fn former_ok(account: &str, from: &str) -> bool {
    from.len() == 14
        && from.starts_with("m-")
        && from[2..].chars().all(|c| c.is_ascii_hexdigit())
        && from != account
}
/// Only whole packages move, by renaming within the same folder tree; one whose name is
/// already taken under the new id stays where it is. The old folder goes once it is empty.
fn adopt_archives(old: &std::path::Path, new: &std::path::Path) -> Result<u64, String> {
    let Ok(list) = std::fs::read_dir(old) else {
        return Ok(0);
    };
    std::fs::create_dir_all(new).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(new, std::fs::Permissions::from_mode(0o700));
    }
    let mut n = 0;
    for e in list.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !name.strip_suffix(".c2conv").is_some_and(conv_id_ok)
            || !e.file_type().is_ok_and(|t| t.is_file())
        {
            continue;
        }
        let to = new.join(&name);
        if std::fs::symlink_metadata(&to).is_ok() {
            continue;
        }
        if std::fs::rename(e.path(), &to).is_ok() {
            n += 1;
        }
    }
    let _ = std::fs::remove_dir(old); // only when nothing is left in it
    Ok(n)
}

fn conv_head(r: &mut impl std::io::BufRead) -> Option<serde_json::Value> {
    use std::io::{BufRead, Read};
    let mut line = String::new();
    r.take(64).read_line(&mut line).ok()?;
    if line.trim_end() != "C2CONV1" {
        return None;
    }
    line.clear();
    r.take(1 << 20).read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}

/// The conversations kept on this computer for an account: each with its id, its size
/// and its head. A file that is not a whole package is not one of them.
#[tauri::command]
pub(crate) fn conv_list(app: AppHandle, account: String) -> Vec<serde_json::Value> {
    let Ok(dir) = conv_dir(&app, &account) else {
        return Vec::new();
    };
    list_archives(&dir)
}
fn list_archives(dir: &std::path::Path) -> Vec<serde_json::Value> {
    let mut all = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".c2conv").filter(|id| conv_id_ok(id)) else {
            continue;
        };
        let Ok(f) = std::fs::File::open(e.path()) else {
            continue;
        };
        let size = f.metadata().map(|m| m.len()).unwrap_or(0);
        let Some(head) = conv_head(&mut std::io::BufReader::new(f)) else {
            continue;
        };
        if head["id"] == id {
            all.push(serde_json::json!({ "id": id, "size": size, "head": head }));
        }
    }
    all
}

/// The timeline of a conversation kept on this computer: its events `[at, kind, text]`
/// in order, as the window draws them.
#[tauri::command]
pub(crate) fn conv_events(
    app: AppHandle,
    account: String,
    id: String,
) -> Result<Vec<serde_json::Value>, String> {
    read_archive(&conv_path(&app, &account, &id)?)
}
fn read_archive(path: &std::path::Path) -> Result<Vec<serde_json::Value>, String> {
    let (mut r, count) = open_archive(path)?;
    read_archive_events(&mut r, count)
}

fn open_archive(
    path: &std::path::Path,
) -> Result<(std::io::BufReader<std::fs::File>, u64), String> {
    let mut r = std::io::BufReader::new(std::fs::File::open(path).map_err(|e| e.to_string())?);
    let head = conv_head(&mut r).ok_or("this file is not a conversation")?;
    Ok((r, head["events"].as_u64().unwrap_or(0)))
}

const SHORT_ARCHIVE: &str = "this conversation's file is cut short";

fn read_archive_events(
    r: &mut impl std::io::BufRead,
    count: u64,
) -> Result<Vec<serde_json::Value>, String> {
    let (mut events, mut line) = (Vec::new(), String::new());
    for _ in 0..count {
        line.clear();
        if r.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Err(SHORT_ARCHIVE.into());
        }
        events.push(serde_json::from_str(&line).map_err(|e| e.to_string())?);
    }
    Ok(events)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArchivePage {
    first_id: u64,
    events: Vec<serde_json::Value>,
    more: bool,
}

/// Like cloud history, `before` is the exclusive event id, or absent for the latest page.
#[tauri::command]
pub(crate) async fn conv_events_page(
    app: AppHandle,
    account: String,
    id: String,
    before: Option<u64>,
) -> Result<ArchivePage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_archive_page(&conv_path(&app, &account, &id)?, before)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn read_archive_page(path: &std::path::Path, before: Option<u64>) -> Result<ArchivePage, String> {
    use std::io::BufRead;
    const PAGE_SIZE: u64 = 400;
    let (mut r, count) = open_archive(path)?;
    let end = before.map_or(count, |id| id.saturating_sub(1).min(count));
    let start = end.saturating_sub(PAGE_SIZE);
    // The archive is newline-delimited. Skip the prefix without allocating or decoding events.
    for _ in 0..start {
        if r.skip_until(b'\n').map_err(|e| e.to_string())? == 0 {
            return Err(SHORT_ARCHIVE.into());
        }
    }
    Ok(ArchivePage {
        first_id: start + 1,
        events: read_archive_events(&mut r, end - start)?,
        more: start > 0,
    })
}

/// The conversations kept on this computer whose messages (the owner's or Claude's)
/// contain `q`, ignoring case: `{id, snippet}`, at most 50. The server's search does not
/// see them any more, and this works offline. Each file is read line by line; a line is
/// parsed only when its raw text could hold `q`. Off the main thread: it reads every file.
#[tauri::command]
pub(crate) async fn conv_search(
    app: AppHandle,
    account: String,
    q: String,
) -> Vec<serde_json::Value> {
    let lq = q.trim().to_lowercase();
    if lq.chars().count() < 2 {
        return Vec::new();
    }
    let Ok(dir) = conv_dir(&app, &account) else {
        return Vec::new();
    };
    tauri::async_runtime::spawn_blocking(move || conv_search_in(&dir, &lq))
        .await
        .unwrap_or_default()
}
fn conv_search_in(dir: &std::path::Path, lq: &str) -> Vec<serde_json::Value> {
    use std::io::BufRead;
    // JSON escapes these, so the raw line cannot be used to rule a line out.
    let plain = !lq.chars().any(|c| c == '"' || c == '\\' || c.is_control());
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if out.len() >= 50 {
            break;
        }
        let name = e.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".c2conv").filter(|id| conv_id_ok(id)) else {
            continue;
        };
        let Ok(f) = std::fs::File::open(e.path()) else {
            continue;
        };
        let mut r = std::io::BufReader::new(f);
        let Some(head) = conv_head(&mut r) else {
            continue;
        };
        let (n, mut line, mut found) = (head["events"].as_u64().unwrap_or(0), String::new(), None);
        for _ in 0..n {
            line.clear();
            if !matches!(r.read_line(&mut line), Ok(k) if k > 0) {
                break;
            }
            if plain && !line.to_lowercase().contains(lq) {
                continue;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            let (Some(kind), Some(text)) = (v[1].as_str(), v[2].as_str()) else {
                continue;
            };
            if (kind == "user" || kind == "text") && text.to_lowercase().contains(lq) {
                found = Some(conv_snippet(text, lq)); // the latest match is the one kept
            }
        }
        if let Some(snippet) = found {
            out.push(serde_json::json!({ "id": id, "snippet": snippet }));
        }
    }
    out
}

/// About 120 characters of `text` on one line around the first place it holds `lq`.
fn conv_snippet(text: &str, lq: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars: Vec<char> = flat.chars().collect();
    // Lowercasing can change a character's length: where each character starts in the
    // lowercased text maps the match back to a character.
    let (mut lower, mut at) = (String::new(), Vec::with_capacity(chars.len()));
    for c in &chars {
        at.push(lower.len());
        lower.extend(c.to_lowercase());
    }
    let hit = lower
        .find(lq)
        .map(|b| at.partition_point(|&x| x <= b).saturating_sub(1))
        .unwrap_or(0);
    let start = hit.saturating_sub(45);
    let end = (start + 120).min(chars.len());
    let mut s: String = chars[start..end].iter().collect();
    if start > 0 {
        s.insert(0, '…');
    }
    if end < chars.len() {
        s.push('…');
    }
    s
}

#[cfg(test)]
mod archive_tests {
    use super::*;
    /// 写到一半中断：只留 .part，正式文件（上一份）不动，重来一次从头写；核对的是磁盘上的字节。
    #[test]
    fn interrupted_move_keeps_the_old_file_and_a_retry_is_whole() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use sha2::Digest;
        let dir = tempfile::tempdir().unwrap();
        let id = "00000000-0000-0000-0000-000000000002";
        let to = dir.path().join("acct").join(format!("{id}.c2conv"));
        let pack = |text: &str| {
            format!("C2CONV1\n{{\"id\":\"{id}\",\"events\":1}}\n[3,\"user\",\"{text}\"]\n")
        };
        let send = |data: &str| write_archive(&to, &STANDARD.encode(data)).unwrap();
        begin_archive(&to).unwrap();
        send(&pack("old"));
        end_archive(&to, true).unwrap();

        begin_archive(&to).unwrap();
        send("C2CONV1\n{");
        // 到这里断电
        assert_eq!(std::fs::read_to_string(&to).unwrap(), pack("old"));
        assert_eq!(list_archives(to.parent().unwrap()).len(), 1);

        begin_archive(&to).unwrap();
        let whole = pack("new");
        send(&whole[..20]);
        assert_eq!(send(&whole[20..]), whole.len() as u64);
        let done = end_archive(&to, true).unwrap();
        assert_eq!(
            done["digest"],
            format!("{:x}", sha2::Sha256::digest(&whole))
        );
        assert_eq!(done["size"], whole.len());
        assert_eq!(done, disk_digest(&to).unwrap()); // 丢了确认：重开后重新算出同一个值
        assert!(!to.with_extension("part").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(to.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }

        begin_archive(&to).unwrap();
        send("x");
        assert!(end_archive(&to, false).unwrap().is_null());
        assert_eq!(std::fs::read_to_string(&to).unwrap(), whole);
    }
    /// 账号从别的服务器搬来：旧 ID 下的完整对话包搬到新 ID 下，新 ID 里已有的同名包不动，
    /// 写到一半的 .part 和别的文件留在原处；旧文件夹搬空了才删。
    #[test]
    fn adopts_a_former_accounts_packages_without_overwriting() {
        let dir = tempfile::tempdir().unwrap();
        let (old, new) = (
            dir.path().join("m-aaaaaaaaaaaa"),
            dir.path().join("m-bbbbbbbbbbbb"),
        );
        std::fs::create_dir_all(&old).unwrap();
        std::fs::create_dir_all(&new).unwrap();
        let pack = |id: &str, text: &str| {
            format!("C2CONV1\n{{\"id\":\"{id}\",\"events\":1}}\n[3,\"user\",\"{text}\"]\n")
        };
        let (a, b, taken) = (
            "00000000-0000-0000-0000-00000000000a",
            "00000000-0000-0000-0000-00000000000b",
            "00000000-0000-0000-0000-00000000000c",
        );
        for id in [a, b, taken] {
            std::fs::write(old.join(format!("{id}.c2conv")), pack(id, "old server")).unwrap();
        }
        std::fs::write(
            new.join(format!("{taken}.c2conv")),
            pack(taken, "already here"),
        )
        .unwrap();
        std::fs::write(
            old.join("00000000-0000-0000-0000-00000000000d.part"),
            "half",
        )
        .unwrap();

        assert_eq!(adopt_archives(&old, &new).unwrap(), 2);
        let mut ids: Vec<_> = list_archives(&new)
            .iter()
            .map(|c| c["id"].as_str().unwrap().to_string())
            .collect();
        ids.sort();
        assert_eq!(ids, [a, b, taken]);
        assert_eq!(
            read_archive(&new.join(format!("{a}.c2conv"))).unwrap()[0][2],
            "old server"
        );
        assert_eq!(
            read_archive(&new.join(format!("{taken}.c2conv"))).unwrap()[0][2],
            "already here"
        );
        assert_eq!(list_archives(&old).len(), 1); // 同名的那份还在旧文件夹
        assert!(old
            .join("00000000-0000-0000-0000-00000000000d.part")
            .exists());

        // 再来一次什么也不搬；旧文件夹搬空了就删掉
        assert_eq!(adopt_archives(&old, &new).unwrap(), 0);
        let lone = dir.path().join("m-cccccccccccc");
        std::fs::create_dir_all(&lone).unwrap();
        std::fs::write(lone.join(format!("{b}.c2conv")), pack(b, "x")).unwrap();
        let fresh = dir.path().join("m-dddddddddddd");
        assert_eq!(adopt_archives(&lone, &fresh).unwrap(), 1);
        assert!(!lone.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fresh.metadata().unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        // 没有旧文件夹：不算错
        assert_eq!(
            adopt_archives(&dir.path().join("m-eeeeeeeeeeee"), &new).unwrap(),
            0
        );
    }
    #[test]
    fn only_a_different_account_id_counts_as_former() {
        assert!(former_ok("m-884c98ea7dc5", "m-1a2b3c4d5e6f"));
        assert!(!former_ok("m-884c98ea7dc5", "m-884c98ea7dc5"));
        assert!(!former_ok("m-884c98ea7dc5", "../m-1a2b3c4d"));
        assert!(!former_ok("m-884c98ea7dc5", "m-1a2b3c4d5e6g"));
        assert!(!former_ok("m-884c98ea7dc5", ""));
    }
    #[test]
    fn lists_opens_and_searches_complete_packages_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let id = "00000000-0000-0000-0000-000000000001";
        let file = dir.path().join(format!("{id}.c2conv"));
        let data =
            format!("C2CONV1\n{{\"id\":\"{id}\",\"events\":1}}\n[3,\"user\",\"Fixture text\"]\n");
        std::fs::write(&file, &data).unwrap();
        std::fs::write(dir.path().join(format!("{id}.part")), &data).unwrap();
        assert_eq!(list_archives(dir.path()).len(), 1);
        assert_eq!(read_archive(&file).unwrap()[0][2], "Fixture text");
        assert_eq!(conv_search_in(dir.path(), "fixture")[0]["id"], id);
        assert_eq!(std::fs::read_to_string(file).unwrap(), data);
    }

    #[test]
    fn long_archive_pages_follow_exclusive_cursor_and_full_read_is_unchanged() {
        use std::io::{BufWriter, Write};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("long.c2conv");
        let count = 1201;
        let mut file = BufWriter::new(std::fs::File::create(&path).unwrap());
        writeln!(file, "C2CONV1\n{{\"events\":{count}}}").unwrap();
        let expected: Vec<_> = (1..=count)
            .map(|id| serde_json::json!([id, "user", format!("Line {id}")]))
            .collect();
        for event in &expected {
            writeln!(file, "{event}").unwrap();
        }
        file.flush().unwrap();
        drop(file);

        let latest = read_archive_page(&path, None).unwrap();
        assert_eq!(latest.events.len(), 400);
        let middle = read_archive_page(&path, Some(latest.first_id)).unwrap();
        let older = read_archive_page(&path, Some(middle.first_id)).unwrap();
        let first = read_archive_page(&path, Some(older.first_id)).unwrap();
        assert_eq!(
            [
                latest.first_id,
                middle.first_id,
                older.first_id,
                first.first_id
            ],
            [802, 402, 2, 1]
        );
        assert_eq!(
            [latest.more, middle.more, older.more, first.more],
            [true, true, true, false]
        );
        assert_eq!(
            [first.events, older.events, middle.events, latest.events].concat(),
            expected
        );
        assert_eq!(read_archive(&path).unwrap(), expected);

        // The edges of the cursor: nothing is before the first event; past the end is the latest page.
        for before in [Some(0), Some(1)] {
            let none = read_archive_page(&path, before).unwrap();
            assert!(none.events.is_empty() && !none.more);
        }
        for before in [Some(count + 1), Some(count + 500)] {
            assert_eq!(
                read_archive_page(&path, before).unwrap().events,
                expected[801..]
            );
        }
    }

    #[test]
    fn archive_pages_of_an_empty_or_cut_short_file() {
        let dir = tempfile::tempdir().unwrap();
        let empty = dir.path().join("empty.c2conv");
        std::fs::write(&empty, "C2CONV1\n{\"events\":0}\n").unwrap();
        let page = read_archive_page(&empty, None).unwrap();
        assert!(page.events.is_empty() && !page.more);

        // The head promises 500 events, the file holds 3: both the skipped part and the page notice.
        let short = dir.path().join("short.c2conv");
        std::fs::write(&short, "C2CONV1\n{\"events\":500}\n[1,\"user\",\"a\"]\n[2,\"user\",\"b\"]\n[3,\"user\",\"c\"]\n").unwrap();
        assert_eq!(
            read_archive_page(&short, None).err().unwrap(),
            SHORT_ARCHIVE
        );
        assert_eq!(read_archive_page(&short, Some(4)).unwrap().events.len(), 3);
    }
}
