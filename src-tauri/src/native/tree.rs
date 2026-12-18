//! 成批的文件操作（以前靠 /usr/bin/python3 小脚本做）：磁盘余量、扫大文件、删空父目录、按清单复制。
//! 给 /rewind 快照和 .worktreeinclude 用；路径清单和 git 一致，都是用 / 的相对路径。

use super::{expand, home, s, R};
use serde_json::{json, Value};
use std::io;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

fn dir_arg(a: &Value, k: &str) -> Result<PathBuf, String> {
    s(a, k)
        .filter(|p| !p.is_empty())
        .map(|p| expand(p, &home()))
        .ok_or_else(|| format!("缺少 {k}"))
}

fn list_arg(a: &Value, k: &str) -> Vec<String> {
    a[k].as_array()
        .map(|v| {
            v.iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

/// path 所在磁盘的余量；给了 sizeOf 再算那个目录里文件的总大小。
fn usage(a: &Value) -> R {
    let path = dir_arg(a, "path")?;
    let free = fs4::available_space(&path).map_err(|e| format!("查不到磁盘余量：{e}"))?;
    let (mut size, mut temp_bytes, mut temp_count) = (0u64, 0u64, 0u64);
    if let Some(d) = s(a, "sizeOf").filter(|p| !p.is_empty()) {
        let root = expand(d, &home());
        let pack = root.join("objects/pack");
        for e in WalkDir::new(&root)
            .follow_root_links(false)
            .into_iter()
            .flatten()
        {
            if !e.file_type().is_file() {
                continue;
            }
            let Ok(meta) = e.metadata() else { continue };
            size += meta.len();
            if e.file_name().as_encoded_bytes().starts_with(b"tmp_")
                && e.path().parent() == Some(pack.as_path())
            {
                temp_bytes += meta.len();
                temp_count += 1;
            }
        }
    }
    let mut result = json!({ "freeBytes": free, "sizeBytes": size, "tempPackBytes": temp_bytes, "tempPackCount": temp_count });
    if let Ok(total) = fs4::total_space(path) {
        result["totalBytes"] = json!(total);
    }
    Ok(result)
}

/// 大于 minBytes 的普通文件；不跟符号链接，跳过 .git 目录和 skip 里的路径（git 列出的被忽略项，文件夹带 /）。
/// repos：里面有 .git（目录或文件）的子目录，带 /，和 git ls-files 列嵌套仓库的写法一样。
/// git 列的未跟踪清单超过输出上限时，快照靠这里认出嵌套仓库。
/// smallBytes：不大于 minBytes、也不在里面的仓库里的文件总大小，就是首次快照要存进去的量。
fn large(a: &Value) -> R {
    let root = dir_arg(a, "path")?;
    let min = a["minBytes"].as_u64().ok_or("缺少 minBytes")?;
    let skip: std::collections::HashSet<String> = list_arg(a, "skip").into_iter().collect();
    let rel_of = |p: &Path| -> Option<String> {
        let rel = p.strip_prefix(&root).ok()?.to_string_lossy().into_owned();
        Some(if cfg!(windows) {
            rel.replace('\\', "/")
        } else {
            rel
        })
    };
    let (mut files, mut repos, mut small) = (Vec::new(), Vec::new(), 0u64);
    // 里面的仓库照旧往下扫（大文件、更里面的仓库照报），只是不算进 smallBytes：记下最外层那个仓库的深度
    let mut in_repo: Option<usize> = None;
    let mut it = WalkDir::new(&root).min_depth(1).into_iter();
    while let Some(e) = it.next() {
        let Ok(e) = e else { continue };
        if in_repo.is_some_and(|d| e.depth() <= d) {
            in_repo = None;
        }
        let Some(rel) = rel_of(e.path()) else {
            continue;
        };
        if e.file_type().is_dir() {
            if e.file_name() == ".git" || skip.contains(&format!("{rel}/")) {
                it.skip_current_dir();
                continue;
            }
            if std::fs::symlink_metadata(e.path().join(".git")).is_ok() {
                repos.push(format!("{rel}/"));
                in_repo.get_or_insert(e.depth());
            }
            continue;
        }
        if !e.file_type().is_file() || e.file_name() == ".git" || skip.contains(&rel) {
            continue;
        }
        let Some(size) = e.metadata().ok().map(|m| m.len()) else {
            continue;
        };
        if size > min {
            files.push(json!({ "path": rel, "size": size }));
        } else if in_repo.is_none() {
            small += size;
        }
    }
    Ok(json!({ "files": files, "repos": repos, "smallBytes": small }))
}

/// 清单里的文件删掉以后，把空下来的上级目录一层层删掉，到 path 为止（path 本身不删）。
fn prune(a: &Value) -> R {
    let root = dir_arg(a, "path")?;
    let mut removed = 0;
    for rel in list_arg(a, "files") {
        let mut dir = Path::new(&rel).parent();
        while let Some(d) = dir.filter(|d| !d.as_os_str().is_empty()) {
            // 不是空目录就删不掉，到此为止
            if std::fs::remove_dir(root.join(d)).is_err() {
                break;
            }
            removed += 1;
            dir = d.parent();
        }
    }
    Ok(json!({ "removed": removed }))
}

enum Copied {
    Done,
    Exists,
    /// 跳过的符号链接
    Link(String),
}

#[cfg(unix)]
fn symlink(target: &Path, dst: &Path, _is_dir: bool) -> io::Result<()> {
    std::os::unix::fs::symlink(target, dst)
}
#[cfg(windows)]
fn symlink(target: &Path, dst: &Path, is_dir: bool) -> io::Result<()> {
    if is_dir {
        std::os::windows::fs::symlink_dir(target, dst)
    } else {
        std::os::windows::fs::symlink_file(target, dst)
    }
}

/// 建好 rel 的上级目录；中间有符号链接或不是目录的就不写，免得写到 worktree 外面去。
fn make_parents(root: &Path, rel: &str) -> Result<(), String> {
    let mut cur = root.to_path_buf();
    let parts: Vec<&str> = rel.split('/').collect();
    for p in &parts[..parts.len() - 1] {
        cur.push(p);
        match std::fs::symlink_metadata(&cur) {
            Ok(m) if m.is_dir() => {}
            Ok(_) => return Err("目标父目录包含符号链接或非目录".into()),
            Err(_) => std::fs::create_dir(&cur).map_err(|e| e.to_string())?,
        }
    }
    Ok(())
}

/// 复制一个文件，已经有的绝不覆盖；权限和修改时间照抄。
fn copy_one(src_root: &Path, dst_root: &Path, rel: &str) -> Result<Copied, String> {
    let (src, dst) = (src_root.join(rel), dst_root.join(rel));
    let m = std::fs::symlink_metadata(&src).map_err(|_| "源文件不存在")?;
    if std::fs::symlink_metadata(&dst).is_ok() {
        return Ok(Copied::Exists);
    }
    make_parents(dst_root, rel)?;
    let done = |r: io::Result<()>| match r {
        Ok(()) => Ok(Copied::Done),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(Copied::Exists),
        Err(e) => Err(e.to_string()),
    };
    if m.file_type().is_symlink() {
        let target = std::fs::read_link(&src).map_err(|e| e.to_string())?;
        let inside = !target.is_absolute()
            && match std::fs::canonicalize(&src) {
                Ok(real) => {
                    real.starts_with(std::fs::canonicalize(src_root).map_err(|e| e.to_string())?)
                }
                Err(_) => return Ok(Copied::Link("符号链接指向的文件不存在".into())),
            };
        if !inside {
            return Ok(Copied::Link("符号链接指向源项目之外".into()));
        }
        return done(symlink(&target, &dst, src.is_dir()));
    }
    if !m.is_file() {
        return Err("不是普通文件".into());
    }
    let mut from = std::fs::File::open(&src).map_err(|e| e.to_string())?;
    let mut to = match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&dst)
    {
        Ok(f) => f,
        Err(e) => return done(Err(e)),
    };
    let r = io::copy(&mut from, &mut to).and_then(|_| {
        if let Ok(t) = m.modified() {
            let _ = to.set_modified(t);
        }
        to.set_permissions(m.permissions())
    });
    if r.is_err() {
        drop(to);
        let _ = std::fs::remove_file(&dst);
    }
    done(r)
}

fn copy(a: &Value) -> R {
    let (src, dst) = (dir_arg(a, "from")?, dir_arg(a, "to")?);
    let (mut copied, mut exists, mut links, mut failed) = (vec![], vec![], vec![], vec![]);
    for rel in list_arg(a, "files") {
        match copy_one(&src, &dst, &rel) {
            Ok(Copied::Done) => copied.push(rel),
            Ok(Copied::Exists) => exists.push(rel),
            Ok(Copied::Link(why)) => links.push(json!({ "path": rel, "reason": why })),
            Err(why) => failed.push(json!({ "path": rel, "reason": why })),
        }
    }
    Ok(
        json!({ "copied": copied, "skippedExisting": exists, "skippedSymlink": links, "failed": failed }),
    )
}

pub fn handle(op: &str, a: &Value) -> R {
    match op {
        "fs.usage" => usage(a),
        "fs.large" => large(a),
        "fs.pruneDirs" => prune(a),
        "fs.copyFiles" => copy(a),
        _ => Err(format!("unknown op {op}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("c2tree-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn usage_packs() {
        let d = tmp("packs");
        let pack = d.join("objects/pack");
        fs::create_dir_all(&pack).unwrap();
        fs::write(pack.join("tmp_pack_a"), b"abc").unwrap();
        fs::write(pack.join("tmp_idx_b"), b"de").unwrap();
        fs::write(pack.join("pack-a.pack"), b"1234").unwrap();
        fs::write(d.join("tmp_x"), b"x").unwrap();
        let u = usage(&json!({ "path": d, "sizeOf": d })).unwrap();
        assert_eq!(u["tempPackCount"], 2);
        assert_eq!(u["tempPackBytes"], 5);
        assert_eq!(u["sizeBytes"], 10);
        assert!(u["totalBytes"].as_u64().unwrap() >= u["freeBytes"].as_u64().unwrap());
        fs::remove_dir_all(d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn usage_skips_links() {
        let d = tmp("links");
        fs::write(d.join("file"), b"x").unwrap();
        std::os::unix::fs::symlink(d.join("file"), d.join("link")).unwrap();
        assert_eq!(
            usage(&json!({ "path": d, "sizeOf": d })).unwrap()["sizeBytes"],
            1
        );
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn usage_and_large() {
        let d = tmp("large");
        fs::create_dir_all(d.join("a/.git")).unwrap();
        fs::write(d.join("a/big.bin"), vec![0u8; 5000]).unwrap();
        fs::write(d.join("a/small.txt"), b"x").unwrap();
        fs::write(d.join("a/.git/pack"), vec![0u8; 9000]).unwrap();
        let r = handle("fs.large", &json!({ "path": d, "minBytes": 1000 })).unwrap();
        assert_eq!(r["files"], json!([{ "path": "a/big.bin", "size": 5000 }]));
        assert_eq!(r["repos"], json!(["a/"]));
        // 里面仓库的小文件不算
        assert_eq!(r["smallBytes"], 0);
        let u = handle("fs.usage", &json!({ "path": d, "sizeOf": d })).unwrap();
        assert!(u["freeBytes"].as_u64().unwrap() > 0);
        assert_eq!(u["sizeBytes"], 14001);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn large_counts_small_bytes_and_skips_ignored() {
        let d = tmp("small");
        fs::create_dir_all(d.join("docs/sub")).unwrap();
        fs::create_dir_all(d.join("src")).unwrap();
        fs::write(d.join("src/a.ts"), vec![0u8; 300]).unwrap();
        fs::write(d.join("src/b.log"), vec![0u8; 400]).unwrap();
        fs::write(d.join("docs/sub/x.pdf"), vec![0u8; 900]).unwrap();
        fs::write(d.join("docs/big.pdf"), vec![0u8; 5000]).unwrap();
        let all = handle("fs.large", &json!({ "path": d, "minBytes": 1000 })).unwrap();
        assert_eq!(all["smallBytes"], 1600);
        let r = handle(
            "fs.large",
            &json!({ "path": d, "minBytes": 1000, "skip": ["docs/", "src/b.log"] }),
        )
        .unwrap();
        assert_eq!(r["smallBytes"], 300);
        assert_eq!(r["files"], json!([]));
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn prune_stops_at_non_empty_and_root() {
        let d = tmp("prune");
        fs::create_dir_all(d.join("x/y/z")).unwrap();
        fs::create_dir_all(d.join("keep/empty")).unwrap();
        fs::write(d.join("keep/f"), b"1").unwrap();
        let r = handle(
            "fs.pruneDirs",
            &json!({ "path": d, "files": ["x/y/z/gone", "keep/empty/gone", "top"] }),
        )
        .unwrap();
        assert_eq!(r["removed"], 4);
        assert!(
            d.is_dir()
                && !d.join("x").exists()
                && d.join("keep/f").exists()
                && !d.join("keep/empty").exists()
        );
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn copy_never_overwrites() {
        let (src, dst) = (tmp("src"), tmp("dst"));
        fs::create_dir_all(src.join("cfg")).unwrap();
        fs::write(src.join(".env"), b"new").unwrap();
        fs::write(src.join("cfg/a.json"), b"{}").unwrap();
        fs::write(dst.join(".env"), b"old").unwrap();
        let r = handle(
            "fs.copyFiles",
            &json!({ "from": src, "to": dst, "files": [".env", "cfg/a.json", "none"] }),
        )
        .unwrap();
        assert_eq!(r["copied"], json!(["cfg/a.json"]));
        assert_eq!(r["skippedExisting"], json!([".env"]));
        assert_eq!(r["failed"][0]["path"], "none");
        assert_eq!(fs::read(dst.join(".env")).unwrap(), b"old");
        assert_eq!(
            fs::metadata(src.join("cfg/a.json"))
                .unwrap()
                .modified()
                .unwrap(),
            fs::metadata(dst.join("cfg/a.json"))
                .unwrap()
                .modified()
                .unwrap()
        );
        fs::remove_dir_all(src).unwrap();
        fs::remove_dir_all(dst).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn copy_links_and_modes() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let (src, dst) = (tmp("lsrc"), tmp("ldst"));
        fs::write(src.join("run.sh"), b"#!/bin/sh").unwrap();
        fs::set_permissions(src.join("run.sh"), fs::Permissions::from_mode(0o750)).unwrap();
        symlink("run.sh", src.join("in")).unwrap();
        symlink("/etc/hosts", src.join("out")).unwrap();
        fs::create_dir_all(src.join("d")).unwrap();
        fs::write(src.join("d/f"), b"1").unwrap();
        symlink("/tmp", dst.join("d")).unwrap();
        let r = handle(
            "fs.copyFiles",
            &json!({ "from": src, "to": dst, "files": ["run.sh", "in", "out", "d/c2tree-none"] }),
        )
        .unwrap();
        assert_eq!(r["copied"], json!(["run.sh", "in"]));
        assert_eq!(r["skippedSymlink"][0]["path"], "out");
        assert_eq!(
            fs::metadata(dst.join("run.sh"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o750
        );
        let r = handle(
            "fs.copyFiles",
            &json!({ "from": src, "to": dst, "files": ["d/f"] }),
        )
        .unwrap();
        // /tmp/f 碰巧存在时会算已存在；不管哪种都不能写到链接外面去
        assert_eq!(r["copied"], json!([]));
        fs::remove_dir_all(src).unwrap();
        fs::remove_dir_all(dst).unwrap();
    }
}
