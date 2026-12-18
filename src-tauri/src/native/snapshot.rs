//! win.snapshot：webview 自己截页面，不走屏幕录制权限。
//! macOS 用 WKWebView takeSnapshot，裁剪和缩放系统就做了；
//! Windows 用 WebView2 CapturePreview，它只会截整个可视区，裁剪和缩小由 fit 来做。
//! rect 是页面坐标（CSS px），maxWidth 是输出 PNG 的像素宽度上限。

use super::{b64, R};
use base64::Engine;
use serde_json::{json, Value};
use std::sync::mpsc;
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow};

/// x, y, 宽, 高（CSS px）
type Rect = (f64, f64, f64, f64);
/// PNG 字节、像素宽、像素高
type Shot = Result<(Vec<u8>, u32, u32), String>;

pub async fn take(app: &AppHandle, w: &WebviewWindow, a: &Value) -> R {
    let target = match a["win"].as_u64() {
        Some(id) if id > 0 => app
            .get_webview_window(&format!("pop-{id}"))
            .ok_or("没有这个窗口")?,
        _ => w.clone(),
    };
    let max_w = a["maxWidth"].as_f64().unwrap_or(1600.0).clamp(64.0, 3200.0);
    let n = |k: &str| a["rect"][k].as_f64().unwrap_or(0.0);
    let rect: Option<Rect> =
        Some((n("x"), n("y"), n("width"), n("height"))).filter(|r| r.2 > 0.0 && r.3 > 0.0);
    let rx = sys::start(&target, rect, max_w)?;
    let (png, width, height) = tauri::async_runtime::spawn_blocking(move || -> Shot {
        let raw = rx
            .recv_timeout(Duration::from_secs(12))
            .map_err(|_| "截图超时".to_string())??;
        sys::finish(raw, rect, max_w)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(json!({ "png": b64().encode(&png), "width": width, "height": height, "bytes": png.len() }))
}

#[cfg(target_os = "macos")]
mod sys {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError, NSNumber, NSPoint, NSRect, NSSize};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

    fn png_of(img: &NSImage) -> Option<(Vec<u8>, u32, u32)> {
        let tiff = img.TIFFRepresentation()?;
        let rep = NSBitmapImageRep::imageRepWithData(&tiff)?;
        let png = unsafe {
            rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
        }?;
        Some((
            png.to_vec(),
            rep.pixelsWide() as u32,
            rep.pixelsHigh() as u32,
        ))
    }

    pub fn start(
        target: &WebviewWindow,
        rect: Option<Rect>,
        max_w: f64,
    ) -> Result<mpsc::Receiver<Shot>, String> {
        let scale = target.scale_factor().unwrap_or(2.0).max(1.0);
        let (tx, rx) = mpsc::channel::<Shot>();
        target
            .with_webview(move |pw| {
                let Some(mtm) = MainThreadMarker::new() else {
                    let _ = tx.send(Err("不在主线程".into()));
                    return;
                };
                let wk: &WKWebView = unsafe { &*(pw.inner() as *const WKWebView) };
                let cfg: Retained<WKSnapshotConfiguration> =
                    unsafe { WKSnapshotConfiguration::new(mtm) };
                let shot_w = match rect {
                    Some((x, y, rw, rh)) => {
                        unsafe {
                            cfg.setRect(NSRect::new(NSPoint::new(x, y), NSSize::new(rw, rh)))
                        };
                        rw
                    }
                    None => wk.frame().size.width,
                };
                let pts = (max_w / scale).min(shot_w).max(1.0);
                unsafe { cfg.setSnapshotWidth(Some(&NSNumber::new_f64(pts))) };
                let block = RcBlock::new(move |img: *mut NSImage, err: *mut NSError| {
                    let r = if let Some(img) = unsafe { img.as_ref() } {
                        png_of(img).ok_or_else(|| "转 PNG 失败".to_string())
                    } else {
                        Err(unsafe { err.as_ref() }
                            .map(|e| e.localizedDescription().to_string())
                            .unwrap_or_else(|| "截图失败".into()))
                    };
                    let _ = tx.send(r);
                });
                unsafe { wk.takeSnapshotWithConfiguration_completionHandler(Some(&cfg), &block) };
            })
            .map_err(|e| e.to_string())?;
        Ok(rx)
    }

    pub fn finish(raw: (Vec<u8>, u32, u32), _: Option<Rect>, _: f64) -> Shot {
        Ok(raw)
    }
}

#[cfg(windows)]
mod sys {
    use super::*;
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2Controller3,
        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    };
    use windows::core::Interface;
    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
    use windows::Win32::UI::Shell::SHCreateMemStream;

    /// 整个可视区的 PNG，和 1 个 CSS px 等于几个图片像素
    type Raw = Result<(Vec<u8>, f64), String>;

    fn read_all(st: &IStream) -> windows::core::Result<Vec<u8>> {
        let mut out = Vec::new();
        let mut buf = vec![0u8; 65536];
        unsafe { st.Seek(0, STREAM_SEEK_SET, None)? };
        loop {
            let mut n = 0u32;
            unsafe {
                st.Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut n))
                    .ok()?
            };
            if n == 0 {
                return Ok(out);
            }
            out.extend_from_slice(&buf[..n as usize]);
        }
    }

    /// 显示器缩放（含系统「文本大小」）× 页面缩放（Ctrl +/-）
    fn px_ratio(ctl: &ICoreWebView2Controller, dpi: f64) -> f64 {
        let (mut raster, mut zoom) = (dpi, 1.0);
        unsafe {
            if let Ok(c3) = ctl.cast::<ICoreWebView2Controller3>() {
                let _ = c3.RasterizationScale(&mut raster);
            }
            let _ = ctl.ZoomFactor(&mut zoom);
        }
        raster * zoom
    }

    pub fn start(
        target: &WebviewWindow,
        _: Option<Rect>,
        _: f64,
    ) -> Result<mpsc::Receiver<Raw>, String> {
        let dpi = target.scale_factor().unwrap_or(1.0);
        let (tx, rx) = mpsc::channel::<Raw>();
        target
            .with_webview(move |pw| {
                let ctl = pw.controller();
                let tx2 = tx.clone();
                let go = || -> windows::core::Result<()> {
                    let ratio = px_ratio(&ctl, dpi);
                    let wv = unsafe { ctl.CoreWebView2()? };
                    let st = unsafe { SHCreateMemStream(None) }
                        .ok_or_else(windows::core::Error::from_thread)?;
                    let st2 = st.clone();
                    let done = CapturePreviewCompletedHandler::create(Box::new(move |res| {
                        let _ = tx2.send(
                            res.and_then(|_| read_all(&st2))
                                .map(|png| (png, ratio))
                                .map_err(|e| format!("截图失败：{}", e.message())),
                        );
                        Ok(())
                    }));
                    unsafe {
                        wv.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &st, &done)
                    }
                };
                if let Err(e) = go() {
                    let _ = tx.send(Err(format!("截图失败：{}", e.message())));
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(rx)
    }

    pub fn finish((png, ratio): (Vec<u8>, f64), rect: Option<Rect>, max_w: f64) -> Shot {
        fit(png, ratio, rect, max_w)
    }
}

/// 从整个可视区的 PNG 里裁出 rect，宽度超过 max_w 就等比缩小。ratio 是 1 个 CSS px 对应几个图片像素。
#[cfg(any(windows, test))]
fn fit(png: Vec<u8>, ratio: f64, rect: Option<Rect>, max_w: f64) -> Shot {
    use image::{imageops::FilterType, DynamicImage, ImageFormat};
    let img = image::load_from_memory_with_format(&png, ImageFormat::Png)
        .map_err(|e| format!("截图解码失败：{e}"))?;
    let (iw, ih) = (img.width(), img.height());
    let cut: DynamicImage = match rect {
        Some((x, y, w, h)) => {
            let px = |v: f64, max: u32| (v * ratio).round().clamp(0.0, max as f64) as u32;
            let (x0, y0, x1, y1) = (px(x, iw), px(y, ih), px(x + w, iw), px(y + h, ih));
            if x1 <= x0 || y1 <= y0 {
                return Err("截图区域在窗口可视范围外".into());
            }
            img.crop_imm(x0, y0, x1 - x0, y1 - y0)
        }
        None => img,
    };
    let max_w = max_w.round() as u32;
    let out = if cut.width() > max_w {
        let h = (cut.height() as f64 * max_w as f64 / cut.width() as f64)
            .round()
            .max(1.0) as u32;
        cut.resize_exact(max_w, h, FilterType::Triangle)
    } else if (cut.width(), cut.height()) == (iw, ih) {
        return Ok((png, iw, ih));
    } else {
        cut
    };
    let mut buf = std::io::Cursor::new(Vec::new());
    out.write_to(&mut buf, ImageFormat::Png)
        .map_err(|e| format!("转 PNG 失败：{e}"))?;
    Ok((buf.into_inner(), out.width(), out.height()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgb, RgbImage};

    /// 200×100 CSS px 的页面，缩放 1.5：左上 (40,20) 起 60×30 是红的，其余白
    fn page() -> Vec<u8> {
        let im = RgbImage::from_fn(300, 150, |x, y| {
            if (60..150).contains(&x) && (30..75).contains(&y) {
                Rgb([255, 0, 0])
            } else {
                Rgb([255, 255, 255])
            }
        });
        let mut b = std::io::Cursor::new(Vec::new());
        im.write_to(&mut b, ImageFormat::Png).unwrap();
        b.into_inner()
    }
    fn all_red(png: &[u8]) -> bool {
        image::load_from_memory(png)
            .unwrap()
            .to_rgb8()
            .pixels()
            .all(|p| p.0 == [255, 0, 0])
    }

    #[test]
    fn crop_follows_dpi() {
        let (png, w, h) = fit(page(), 1.5, Some((40.0, 20.0, 60.0, 30.0)), 1600.0).unwrap();
        assert_eq!((w, h), (90, 45));
        assert!(all_red(&png));
    }

    #[test]
    fn shrinks_to_max_width() {
        let (png, w, h) = fit(page(), 1.5, Some((40.0, 20.0, 60.0, 30.0)), 64.0).unwrap();
        assert_eq!((w, h), (64, 32));
        assert!(all_red(&png));
        let (_, w, h) = fit(page(), 1.5, None, 100.0).unwrap();
        assert_eq!((w, h), (100, 50));
    }

    #[test]
    fn edges() {
        // 不裁不缩就原样返回
        let src = page();
        assert_eq!(
            fit(src.clone(), 1.5, None, 1600.0).unwrap(),
            (src, 300, 150)
        );
        // 超出右下角的部分截掉，完全在外面才报错
        let (_, w, h) = fit(page(), 1.5, Some((180.0, 90.0, 100.0, 100.0)), 1600.0).unwrap();
        assert_eq!((w, h), (30, 15));
        assert!(fit(page(), 1.5, Some((300.0, 0.0, 10.0, 10.0)), 1600.0).is_err());
    }
}
