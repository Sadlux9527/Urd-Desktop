use serde_json::Value;
#[cfg(any(windows, test))]
use std::path::Path;

#[cfg(any(windows, test))]
fn sanitize_shortcut_name(title: &str) -> String {
    let mut name = String::new();
    let mut units = 0;
    for c in title
        .trim()
        .chars()
        .filter(|c| !c.is_control() && !"<>:\"/\\|?*".contains(*c))
    {
        units += c.len_utf16();
        if units > 96 {
            break;
        }
        name.push(c);
    }
    let name = name.trim_end_matches([' ', '.']);
    if name.is_empty() {
        return "成品".into();
    }
    let stem = name
        .split('.')
        .next()
        .unwrap()
        .trim_end()
        .to_ascii_uppercase();
    let numbered = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|s| s.chars().count() == 1 && "123456789¹²³".contains(s));
    if numbered
        || matches!(
            stem.as_str(),
            "CON" | "NUL" | "PRN" | "AUX" | "CONIN$" | "CONOUT$"
        )
    {
        format!("_{name}")
    } else {
        name.into()
    }
}

#[cfg(any(windows, test))]
fn allowed_link(path: &Path, dir: &Path) -> bool {
    // Windows 路径不分大小写
    let same = |a: &Path, b: &Path| {
        a.to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy())
    };
    path.parent().is_some_and(|p| same(p, dir))
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
}

#[cfg(any(windows, test))]
fn png_to_ico(png: &[u8]) -> image::ImageResult<Vec<u8>> {
    use image::{
        codecs::ico::{IcoEncoder, IcoFrame},
        imageops, ExtendedColorType, ImageFormat,
    };
    let src = image::load_from_memory_with_format(png, ImageFormat::Png)?.into_rgba8();
    let mut frames = Vec::new();
    for size in [256, 48, 32, 16] {
        let pixels = imageops::resize(&src, size, size, imageops::FilterType::Lanczos3);
        frames.push(IcoFrame::as_png(
            &pixels,
            size,
            size,
            ExtendedColorType::Rgba8,
        )?);
    }
    let mut bytes = Vec::new();
    IcoEncoder::new(&mut bytes).encode_images(&frames)?;
    Ok(bytes)
}

#[tauri::command]
pub fn open_artifact_window(app: tauri::AppHandle, id: String) -> Result<(), String> {
    crate::open_intent::artifact(&id).ok_or("成品 id 不对")?;
    crate::artifact_win::open(&app, id);
    Ok(())
}

#[tauri::command]
pub async fn install_artifact_shortcut(
    id: String,
    title: String,
    desktop: bool,
    png: Vec<u8>,
) -> Result<Value, String> {
    #[cfg(windows)]
    return win::run(id, Some((title, desktop, png))).await;
    #[cfg(not(windows))]
    {
        let _ = (id, title, desktop, png);
        Err("只有 Windows 支持安装成品快捷方式".into())
    }
}

#[tauri::command]
pub async fn uninstall_artifact_shortcut(id: String) -> Result<(), String> {
    #[cfg(windows)]
    return win::run(id, None).await.map(|_| ());
    #[cfg(not(windows))]
    {
        let _ = id;
        Err("只有 Windows 支持卸载成品快捷方式".into())
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::{ffi::OsString, fs, io::ErrorKind, os::windows::ffi::OsStringExt, path::PathBuf};
    use windows::{
        core::{Interface, GUID, HSTRING},
        Win32::{System::Com::*, UI::Shell::*},
    };

    type Install = (String, bool, Vec<u8>);
    type Error = Box<dyn std::error::Error>;

    struct Com;
    impl Drop for Com {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }

    pub async fn run(id: String, install: Option<Install>) -> Result<Value, String> {
        crate::open_intent::artifact(&id).ok_or("成品 id 不对")?;
        // 阻塞线程池里的线程可能已被别的模块按 MTA 初始化过 COM，新开一条线程才能稳定拿到 STA。
        tauri::async_runtime::spawn_blocking(move || {
            std::thread::spawn(move || unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                    .ok()
                    .map_err(|e| e.to_string())?;
                let _com = Com;
                update(&id, install).map_err(|e| e.to_string())
            })
            .join()
            .map_err(|_| "快捷方式线程出错".to_string())?
        })
        .await
        .map_err(|e| e.to_string())?
    }

    fn remove(path: &Path) -> std::io::Result<()> {
        match fs::remove_file(path) {
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            r => r,
        }
    }

    fn folder(id: &GUID) -> windows::core::Result<PathBuf> {
        unsafe {
            let raw = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None)?;
            let path = PathBuf::from(OsString::from_wide(raw.as_wide()));
            CoTaskMemFree(Some(raw.0.cast()));
            Ok(path)
        }
    }

    // 记下的这份还在、在当前的开始菜单或桌面目录里、确实指向这个成品，才算数；
    // 原路径可能被同名成品或用户的其他快捷方式占用，桌面也可能被 OneDrive 挪走。认不出的就不碰，也不挡卸载和删除。
    fn recorded(app: &Value, key: &str, dir: &Path, args: &str) -> Option<PathBuf> {
        let path = app[key].as_str().map(PathBuf::from)?;
        if !allowed_link(&path, dir) || !path.try_exists().unwrap_or(false) || path.is_symlink() {
            return None;
        }
        let ours = unsafe {
            (|| -> windows::core::Result<bool> {
                let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                link.cast::<IPersistFile>()?
                    .Load(&HSTRING::from(path.as_path()), STGM_READ)?;
                let mut buf = [0; 1024];
                link.GetArguments(&mut buf)?;
                let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                Ok(String::from_utf16_lossy(&buf[..end]) == args)
            })()
        };
        ours.unwrap_or(false).then_some(path)
    }

    fn save(file: &IPersistFile, dir: &Path, name: &str) -> Result<PathBuf, Error> {
        fs::create_dir_all(dir)?;
        for i in 1.. {
            let path = dir.join(if i == 1 {
                format!("{name}.lnk")
            } else {
                format!("{name} ({i}).lnk")
            });
            match fs::File::create_new(&path) {
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
                Ok(_) => {}
            }
            if let Err(e) = unsafe { file.Save(&HSTRING::from(path.as_path()), false) } {
                let _ = fs::remove_file(&path);
                return Err(e.into());
            }
            return Ok(path);
        }
        unreachable!()
    }

    fn update(id: &str, install: Option<Install>) -> Result<Value, Error> {
        let root = crate::native::data_dir().join("artifacts").join(id);
        let meta: Value = serde_json::from_slice(&fs::read(root.join("meta.json"))?)?;
        let app = &meta["app"];
        let menu = folder(&FOLDERID_Programs)?.join("Urd 成品");
        let args = format!("--artifact {id}");
        let icon = root.join("app.ico");
        let (old, old_desktop) = if app["kind"] == "win-lnk" {
            let extra = folder(&FOLDERID_Desktop)
                .ok()
                .and_then(|dir| recorded(app, "desktopPath", &dir, &args));
            (recorded(app, "path", &menu, &args), extra)
        } else {
            (None, None)
        };
        let Some((title, add_desktop, png)) = install else {
            for path in old.iter().chain(old_desktop.iter()) {
                remove(path)?;
            }
            remove(&icon)?;
            return Ok(Value::Null);
        };
        let name = sanitize_shortcut_name(&title);
        let exe = std::env::current_exe()?;
        let file = unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&HSTRING::from(exe.as_path()))?;
            link.SetArguments(&HSTRING::from(&args))?;
            link.SetWorkingDirectory(&HSTRING::from(exe.parent().ok_or("找不到程序目录")?))?;
            link.SetDescription(&HSTRING::from(&title))?;
            if png_to_ico(&png).is_ok_and(|bytes| fs::write(&icon, bytes).is_ok()) {
                let _ = link.SetIconLocation(&HSTRING::from(icon.as_path()), 0);
            }
            link.cast::<IPersistFile>()?
        };
        // 补装时保留还在的那一份，避免生成重复项。
        let path = match &old {
            Some(p) => p.clone(),
            None => save(&file, &menu, &name)?,
        };
        let mut result = serde_json::json!({ "path": path });
        let extra = match (add_desktop, old_desktop) {
            (true, Some(p)) => Ok(Some(p)),
            (true, None) => folder(&FOLDERID_Desktop)
                .map_err(Error::from)
                .and_then(|dir| save(&file, &dir, &name))
                .map(Some),
            (false, Some(p)) => remove(&p).map(|_| None).map_err(Error::from),
            (false, None) => Ok(None),
        };
        match extra {
            Ok(Some(p)) => result["desktopPath"] = serde_json::json!(p),
            Ok(None) => {}
            Err(e) => {
                if old.is_none() {
                    let _ = fs::remove_file(path);
                }
                return Err(e);
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Cursor, path::Path};

    #[test]
    fn names() {
        assert_eq!(sanitize_shortcut_name("中文🌈<>:\"/\\|?*\n. . "), "中文🌈");
        for name in ["CON", "nul.txt", "COM1", "lpt9", "PRN", "Aux", "COM²"] {
            assert_ne!(sanitize_shortcut_name(name), name);
        }
        assert!(!sanitize_shortcut_name("...").is_empty());
        let long = sanitize_shortcut_name(&"字🌈".repeat(200));
        assert!(long.starts_with("字🌈") && long.encode_utf16().count() <= 100);
    }

    #[test]
    fn icon_directory() {
        let mut png = Cursor::new(Vec::new());
        image::RgbaImage::new(256, 256)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let ico = png_to_ico(png.get_ref()).unwrap();
        assert_eq!(&ico[..6], &[0, 0, 1, 0, 4, 0]);
        for (entry, size) in ico[6..].as_chunks::<16>().0.iter().zip([0, 48, 32, 16]) {
            assert_eq!(&entry[..2], &[size, size]);
        }
    }

    #[test]
    fn only_direct_links() {
        let dir = Path::new("/Desktop");
        assert!(allowed_link(Path::new("/Desktop/中文.lnk"), dir));
        assert!(allowed_link(Path::new("/desktop/x.LNK"), dir));
        for path in [
            "/Other/x.lnk",
            "/Desktop/../x.lnk",
            "/Desktop/sub/x.lnk",
            "/Desktop/x.txt",
        ] {
            assert!(!allowed_link(Path::new(path), dir));
        }
    }
}
