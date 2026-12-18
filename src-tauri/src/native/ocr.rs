//! 文字识别：用系统自带的 OCR，不装模型。
//! macOS 用 Vision（VNRecognizeTextRequest，精确档，中英文，开语言校正），和老补丁 c2native-doc.m 一致；
//! Windows 用 Windows.Media.Ocr（按系统已装的语言包识别，没有置信度，conf 统一给 1）。
//! 输入是一张图片的字节（PNG/JPEG…），PDF 页由前端用 pdfjs 先画成 PNG 再送进来。
//! 返回的 box 统一成归一化、左上原点的 [x, y, w, h]。

use serde_json::{json, Value};

pub struct Line {
    pub text: String,
    pub conf: f64,
    pub bx: [f64; 4],
}

pub fn handle(a: &Value) -> super::R {
    use base64::Engine;
    let bytes = if let Some(b) = super::s(a, "b64") {
        super::b64()
            .decode(b)
            .map_err(|e| format!("b64 不合法：{e}"))?
    } else if let Some(p) = super::s(a, "path") {
        std::fs::read(super::expand(p, &super::home())).map_err(|e| format!("读不了图片：{e}"))?
    } else {
        return Err("缺少 b64 或 path".into());
    };
    let langs: Vec<String> = a
        .get("languages")
        .and_then(|v| v.as_array())
        .map(|v| {
            v.iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect()
        })
        .filter(|v: &Vec<String>| !v.is_empty())
        .unwrap_or_else(|| vec!["zh-Hans".into(), "en-US".into()]);
    let fast = a.get("fast").and_then(|v| v.as_bool()).unwrap_or(false);
    let t0 = std::time::Instant::now();
    let (lines, w, h) = recognize(&bytes, &langs, fast)?;
    let text = lines
        .iter()
        .map(|l| l.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let avg = if lines.is_empty() {
        0.0
    } else {
        lines.iter().map(|l| l.conf).sum::<f64>() / lines.len() as f64
    };
    Ok(json!({
        "text": text,
        "lines": lines.iter().map(|l| json!({ "text": l.text, "conf": l.conf, "box": l.bx })).collect::<Vec<_>>(),
        "avgConfidence": avg,
        "width": w,
        "height": h,
        "page": a.get("page").and_then(|v| v.as_u64()).unwrap_or(0),
        "ms": t0.elapsed().as_millis() as u64,
    }))
}

#[cfg(target_os = "macos")]
fn recognize(bytes: &[u8], langs: &[String], fast: bool) -> Result<(Vec<Line>, u32, u32), String> {
    use objc2::AllocAnyThread;
    use objc2_foundation::{NSArray, NSData, NSDictionary, NSString};
    use objc2_vision::{
        VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
    };

    let (w, h) = image_size(bytes).unwrap_or((0, 0));
    objc2::rc::autoreleasepool(|_| {
        let data = NSData::with_bytes(bytes);
        let req = VNRecognizeTextRequest::new();
        req.setRecognitionLevel(if fast {
            VNRequestTextRecognitionLevel::Fast
        } else {
            VNRequestTextRecognitionLevel::Accurate
        });
        req.setUsesLanguageCorrection(true);
        let ls: Vec<_> = langs.iter().map(|l| NSString::from_str(l)).collect();
        req.setRecognitionLanguages(&NSArray::from_retained_slice(&ls));
        let handler = VNImageRequestHandler::initWithData_options(
            VNImageRequestHandler::alloc(),
            &data,
            &NSDictionary::new(),
        );
        let r: &VNRequest = &req;
        let reqs = NSArray::from_slice(&[r]);
        handler
            .performRequests_error(&reqs)
            .map_err(|e| format!("识别失败：{}", e.localizedDescription()))?;
        let mut out = Vec::new();
        if let Some(results) = req.results() {
            for obs in results.iter() {
                let cands = obs.topCandidates(1);
                let Some(best) = cands.firstObject() else {
                    continue;
                };
                let b = unsafe { obs.boundingBox() };
                // Vision 是左下原点，换成左上
                out.push(Line {
                    text: best.string().to_string(),
                    conf: best.confidence() as f64,
                    bx: [
                        b.origin.x,
                        1.0 - b.origin.y - b.size.height,
                        b.size.width,
                        b.size.height,
                    ],
                });
            }
        }
        Ok((out, w, h))
    })
}

#[cfg(windows)]
fn recognize(bytes: &[u8], langs: &[String], _fast: bool) -> Result<(Vec<Line>, u32, u32), String> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::BitmapDecoder;
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

    let e = |x: windows::core::Error| format!("识别失败：{}", x.message());
    let stream = InMemoryRandomAccessStream::new().map_err(e)?;
    let writer = DataWriter::CreateDataWriter(&stream).map_err(e)?;
    writer.WriteBytes(bytes).map_err(e)?;
    writer.StoreAsync().map_err(e)?.join().map_err(e)?;
    writer.FlushAsync().map_err(e)?.join().map_err(e)?;
    writer.DetachStream().map_err(e)?;
    stream.Seek(0).map_err(e)?;
    let decoder = BitmapDecoder::CreateAsync(&stream)
        .map_err(e)?
        .join()
        .map_err(e)?;
    let bmp = decoder
        .GetSoftwareBitmapAsync()
        .map_err(e)?
        .join()
        .map_err(e)?;
    let (w, h) = (
        bmp.PixelWidth().map_err(e)? as u32,
        bmp.PixelHeight().map_err(e)? as u32,
    );

    // 先按要的语言找已装的语言包，找不到就用系统界面语言
    let mut engine = None;
    for l in langs {
        let tag = match l.as_str() {
            "zh-Hans" => "zh-Hans-CN",
            "zh-Hant" => "zh-Hant-TW",
            x => x,
        };
        if let Ok(lang) = Language::CreateLanguage(&HSTRING::from(tag)) {
            if OcrEngine::IsLanguageSupported(&lang).unwrap_or(false) {
                if let Ok(en) = OcrEngine::TryCreateFromLanguage(&lang) {
                    engine = Some(en);
                    break;
                }
            }
        }
    }
    let engine = match engine {
        Some(en) => en,
        None => OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| {
            "系统没有可用的 OCR 语言包（设置 → 时间和语言 → 语言里装一个）".to_string()
        })?,
    };
    let res = engine.RecognizeAsync(&bmp).map_err(e)?.join().map_err(e)?;
    let (fw, fh) = (w.max(1) as f64, h.max(1) as f64);
    let mut out = Vec::new();
    for line in res.Lines().map_err(e)? {
        let mut text = line.Text().map_err(e)?.to_string();
        let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
        for word in line.Words().map_err(e)? {
            let r = word.BoundingRect().map_err(e)?;
            x0 = x0.min(r.X as f64);
            y0 = y0.min(r.Y as f64);
            x1 = x1.max((r.X + r.Width) as f64);
            y1 = y1.max((r.Y + r.Height) as f64);
        }
        if x0 > x1 {
            continue;
        }
        // 中文按词识别时中间会插空格，去掉 CJK 字符之间的空格
        if text.chars().any(is_cjk) {
            text = squeeze_cjk_spaces(&text);
        }
        out.push(Line {
            text,
            conf: 1.0,
            bx: [x0 / fw, y0 / fh, (x1 - x0) / fw, (y1 - y0) / fh],
        });
    }
    Ok((out, w, h))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn recognize(_: &[u8], _: &[String], _: bool) -> Result<(Vec<Line>, u32, u32), String> {
    Err("这个系统上没有 OCR".into())
}

#[cfg(any(windows, test))]
fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x3000..=0x303F | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0xFF00..=0xFFEF)
}

#[cfg(any(windows, test))]
fn squeeze_cjk_spaces(s: &str) -> String {
    let cs: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    for (i, &c) in cs.iter().enumerate() {
        if c == ' ' && i > 0 && i + 1 < cs.len() && is_cjk(cs[i - 1]) && is_cjk(cs[i + 1]) {
            continue;
        }
        out.push(c);
    }
    out
}

/// 从 PNG 头里读宽高（Vision 不回图片尺寸；前端送来的都是 PNG）。
#[cfg(target_os = "macos")]
fn image_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() > 24 && &b[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some((
            u32::from_be_bytes(b[16..20].try_into().ok()?),
            u32::from_be_bytes(b[20..24].try_into().ok()?),
        ));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cjk_spaces() {
        assert_eq!(squeeze_cjk_spaces("你 好 world 世 界"), "你好 world 世界");
        assert_eq!(squeeze_cjk_spaces("hello world"), "hello world");
    }
}
