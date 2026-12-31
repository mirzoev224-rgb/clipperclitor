#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod net_proxy;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}},
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};
use fs2::FileExt;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, State,
};

static TOOLS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Default)]
struct AppState { jobs: Mutex<HashMap<String, Arc<AtomicBool>>>, children: Mutex<HashMap<String, Arc<Mutex<Child>>>>, staging: Mutex<HashMap<String, PathBuf>> }
#[derive(Serialize)] struct VideoInfo { title: String, duration: Option<f64>, thumbnail: Option<String>, channel: Option<String>, formats: Vec<FormatInfo>, sizes: HashMap<String, HashMap<String, Option<u64>>>, audio_sizes: HashMap<String, Option<u64>> }
#[derive(Serialize)] struct FormatInfo { format_id: String, ext: String, height: Option<u32>, resolution: Option<String>, note: Option<String> }
#[derive(Serialize)] struct ComponentVersions { ytdlp: String, ffmpeg: String }

fn tools_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = base.join("tools"); fs::create_dir_all(&dir).map_err(|e| e.to_string())?; Ok(dir)
}
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const FFMPEG_ZIP_URL: &str = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";

fn hidden_command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    // yt-dlp creates temporary files in the current directory while probing formats.
    // Launching the app from a shortcut/Win+R can leave cwd as C:\Windows\System32,
    // which is not writable for a regular user (Permission denied -> analysis fails).
    // Always run bundled tools from their own writable directory.
    if let Some(dir) = program.parent().filter(|p| !p.as_os_str().is_empty()) {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}
fn is_youtube_url(url: &str) -> bool {
    let u = url.to_ascii_lowercase();
    u.contains("youtube.com") || u.contains("youtu.be") || u.contains("youtube-nocookie.com")
}
/// Network hardening for throttled/blocked regions: prefer IPv4 (YouTube treats IPv6 harshly),
/// avoid premature socket timeouts, keep retrying and split downloads into chunks.
fn add_network_args(cmd: &mut Command, url: &str, downloading: bool) {
    cmd.args(["--socket-timeout", "30", "--retries", "20", "--fragment-retries", "20"]);
    if is_youtube_url(url) {
        // Route YouTube through the built-in local proxy, which resolves hostnames over
        // DNS-over-HTTPS (with a Quad9 DNS fallback). This keeps YouTube working when
        // ISP/national DNS drops its domains; other sites keep using system DNS as before.
        if let Some(proxy) = net_proxy::proxy_url_for_ytdlp() {
            cmd.arg("--proxy").arg(proxy);
        }
        cmd.arg("--force-ipv4");
        if downloading {
            cmd.args(["--concurrent-fragments", "4", "--http-chunk-size", "1M"]);
        }
    }
}
fn video_format(quality: &str, container: &str) -> String {
    let limit = match quality {
        "2160p" => "[height<=2160]",
        "1440p" => "[height<=1440]",
        "1080p" => "[height<=1080]",
        "720p" => "[height<=720]",
        "480p" => "[height<=480]",
        "360p" => "[height<=360]",
        _ => "",
    };
    if container == "webm" {
        format!("bestvideo[ext=webm]{limit}+bestaudio[ext=webm]/bestvideo[ext=webm]{limit}+bestaudio[acodec=opus]/best[ext=webm]{limit}/bestvideo[vcodec^=vp9]{limit}+bestaudio[acodec=opus]/bestvideo[vcodec^=vp09]{limit}+bestaudio[acodec=opus]")
    } else {
        format!("bestvideo[ext=mp4]{limit}+bestaudio[ext=m4a]/bestvideo[ext=mp4]{limit}+bestaudio/best[ext=mp4]{limit}/bestvideo{limit}+bestaudio/best{limit}")
    }
}
fn format_ext(f: &serde_json::Value) -> &str { f.get("ext").and_then(|x| x.as_str()).unwrap_or("") }
fn format_height(f: &serde_json::Value) -> u64 { f.get("height").and_then(|x| x.as_u64()).unwrap_or(0) }
fn format_tbr(f: &serde_json::Value) -> f64 { f.get("tbr").and_then(|x| x.as_f64()).or_else(|| f.get("abr").and_then(|x| x.as_f64())).unwrap_or(0.0) }
fn format_codec_rank(f: &serde_json::Value) -> u64 {
    let v = f.get("vcodec").and_then(|x| x.as_str()).unwrap_or("").to_ascii_lowercase();
    if v.starts_with("av01") || v.starts_with("av1") { 3 } else if v.contains("vp9") || v.contains("vp09") { 2 } else if v.contains("avc") || v.contains("h264") { 1 } else { 0 }
}
fn format_direct(f: &serde_json::Value) -> u64 {
    let p = f.get("protocol").and_then(|x| x.as_str()).unwrap_or("");
    if p.contains("m3u8") || p.contains("hls") { 0 } else { 1 }
}
fn format_score(f: &serde_json::Value) -> (u64, u64, u64, u64) {
    (format_height(f), format_codec_rank(f), format_direct(f), (format_tbr(f) * 1000.0) as u64)
}
fn format_size_bytes(f: &serde_json::Value, duration: Option<f64>) -> Option<u64> {
    let direct = f.get("filesize").and_then(|x| x.as_u64())
        .or_else(|| f.get("filesize_approx").and_then(|x| x.as_u64()))
        .or_else(|| f.get("filesize_approx").and_then(|x| x.as_f64()).map(|v| v as u64));
    if let Some(v) = direct.filter(|v| *v > 0) { return Some(v); }
    let url = f.get("url").and_then(|x| x.as_str()).unwrap_or("");
    for marker in ["clen=", "clen%3D", "clen%3d"] {
        if let Some(pos) = url.find(marker) {
            let digits: String = url[pos + marker.len()..].chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(v) = digits.parse::<u64>() { if v > 0 { return Some(v); } }
        }
    }
    let tbr = format_tbr(f);
    let dur = duration.or_else(|| f.get("duration").and_then(|x| x.as_f64()))?;
    if tbr <= 0.0 || dur <= 0.0 { return None; }
    Some((tbr * 1000.0 / 8.0 * dur) as u64)
}
fn format_vcodec(f: &serde_json::Value) -> String { f.get("vcodec").and_then(|x| x.as_str()).unwrap_or("none").to_ascii_lowercase() }
fn format_acodec(f: &serde_json::Value) -> String { f.get("acodec").and_then(|x| x.as_str()).unwrap_or("none").to_ascii_lowercase() }
fn best_video_format<'a>(formats: &'a [serde_json::Value], cap: u64, pred: impl Fn(&serde_json::Value) -> bool) -> Option<&'a serde_json::Value> {
    formats.iter().filter(|f| {
        let v = format_vcodec(f); let a = format_acodec(f);
        v != "none" && a == "none" && format_height(f) <= cap && pred(f)
    }).max_by_key(|f| format_score(f))
}
fn best_muxed_format<'a>(formats: &'a [serde_json::Value], cap: u64, pred: impl Fn(&serde_json::Value) -> bool) -> Option<&'a serde_json::Value> {
    formats.iter().filter(|f| {
        let v = format_vcodec(f); let a = format_acodec(f);
        v != "none" && a != "none" && format_height(f) <= cap && pred(f)
    }).max_by_key(|f| format_score(f))
}
fn best_audio_format<'a>(formats: &'a [serde_json::Value], pred: impl Fn(&serde_json::Value) -> bool) -> Option<&'a serde_json::Value> {
    formats.iter().filter(|f| format_vcodec(f) == "none" && format_acodec(f) != "none" && pred(f))
        .max_by_key(|f| (format_tbr(f) * 1000.0) as u64)
}
fn combined_size(video: Option<&serde_json::Value>, audio: Option<&serde_json::Value>, duration: Option<f64>) -> Option<u64> {
    let vs = format_size_bytes(video?, duration)?;
    let asz = audio.and_then(|a| format_size_bytes(a, duration)).unwrap_or(0);
    Some(vs + asz)
}
fn estimate_size(formats: &[serde_json::Value], container: &str, limit: Option<u64>, duration: Option<f64>) -> Option<u64> {
    let cap = limit.unwrap_or(u64::MAX);
    if container == "webm" {
        let audio_webm = best_audio_format(formats, |f| format_ext(f) == "webm");
        let audio_opus = || best_audio_format(formats, |f| format_acodec(f).starts_with("opus"));
        let video_webm = best_video_format(formats, cap, |f| format_ext(f) == "webm");
        if let Some(size) = combined_size(video_webm, audio_webm.or_else(|| audio_opus()), duration) { return Some(size); }
        let muxed_webm = best_muxed_format(formats, cap, |f| format_ext(f) == "webm");
        if let Some(size) = muxed_webm.and_then(|m| format_size_bytes(m, duration)) { return Some(size); }
        let video_vp9 = best_video_format(formats, cap, |f| { let v = format_vcodec(f); v.starts_with("vp9") || v.starts_with("vp09") });
        return combined_size(video_vp9, audio_opus(), duration);
    }
    let audio_m4a = best_audio_format(formats, |f| format_ext(f) == "m4a");
    let audio_any = best_audio_format(formats, |_| true);
    let video_mp4 = best_video_format(formats, cap, |f| format_ext(f) == "mp4");
    if let Some(size) = combined_size(video_mp4, audio_m4a.or(audio_any), duration) { return Some(size); }
    let muxed_mp4 = best_muxed_format(formats, cap, |f| format_ext(f) == "mp4");
    if let Some(size) = muxed_mp4.and_then(|m| format_size_bytes(m, duration)) { return Some(size); }
    let video_any = best_video_format(formats, cap, |_| true);
    if let Some(size) = combined_size(video_any, audio_any, duration) { return Some(size); }
    best_muxed_format(formats, cap, |_| true).and_then(|m| format_size_bytes(m, duration))
}
fn estimate_audio_sizes(formats: &[serde_json::Value], duration: Option<f64>) -> HashMap<String, Option<u64>> {
    let dur = duration.filter(|d| *d > 0.0);
    let m4a_stream = best_audio_format(formats, |f| format_ext(f) == "m4a")
        .or_else(|| best_audio_format(formats, |_| true))
        .and_then(|f| format_size_bytes(f, duration));
    // m4a: размер лучшего аудиопотока, иначе оценка AAC V0 ≈ 256 кбит/с
    let m4a = m4a_stream.or_else(|| dur.map(|d| (d * 256_000.0 / 8.0) as u64));
    // mp3: --audio-quality 0 (VBR V0, в среднем ≈ 245 кбит/с)
    let mp3 = dur.map(|d| (d * 245_000.0 / 8.0) as u64);
    // wav: 16 бит, стерео, 48 кГц = 192 000 байт/с; flac ≈ 60% от wav
    let wav = dur.map(|d| (d * 192_000.0) as u64);
    let flac = dur.map(|d| (d * 192_000.0 * 0.6) as u64);
    let mut out = HashMap::new();
    out.insert("mp3".to_string(), mp3);
    out.insert("m4a".to_string(), m4a);
    out.insert("wav".to_string(), wav);
    out.insert("flac".to_string(), flac);
    out
}
fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null());
        cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill").args(["-9", &pid.to_string()]).status();
    }
}
#[derive(Clone, Serialize)]
struct ComponentProgress { component: String, stage: String, downloaded: u64, total: u64 }
fn emit_component(app: &tauri::AppHandle, component: &str, stage: &str, downloaded: u64, total: u64) {
    let _ = app.emit("component-progress", ComponentProgress { component: component.to_string(), stage: stage.to_string(), downloaded, total });
}
fn tool_version(exe: &Path, args: &[&str]) -> Result<String, String> {
    let out = hidden_command(exe).args(args).output().map_err(|e| e.to_string())?;
    if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().to_string()); }
    Ok(String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or("").trim().to_string())
}
fn fingerprint(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{}:{}", meta.len(), modified))
}
fn marker_path(dir: &Path, name: &str) -> PathBuf { dir.join(format!(".{name}.ready")) }
fn cached_version(dir: &Path, name: &str, exe: &Path) -> Option<String> {
    let content = fs::read_to_string(marker_path(dir, name)).ok()?;
    let mut lines = content.lines();
    if lines.next()? != fingerprint(exe)? { return None; }
    let version = lines.next()?.trim();
    if version.is_empty() { None } else { Some(version.to_string()) }
}
fn mark_ready(dir: &Path, name: &str, exe: &Path, version: &str) {
    if let Some(fp) = fingerprint(exe) {
        let _ = fs::write(marker_path(dir, name), format!("{fp}\n{version}\n"));
    }
}
fn http_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent(format!("ClipperClitor/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(900))
        .build()
        .map_err(|e| format!("Не удалось создать HTTP-клиент: {e}"))
}
fn part_path(path: &Path) -> PathBuf { PathBuf::from(format!("{}.part", path.display())) }
fn file_len(path: &Path) -> u64 { fs::metadata(path).map(|m| m.len()).unwrap_or(0) }
fn replace_file(src: &Path, dest: &Path) -> Result<(), String> {
    let backup = PathBuf::from(format!("{}.old", dest.display()));
    let _ = fs::remove_file(&backup);
    let had_dest = dest.exists();
    if had_dest {
        if let Err(error) = fs::rename(dest, &backup) {
            return Err(format!("Не удалось заменить файл: {error}"));
        }
    }
    match fs::rename(src, dest) {
        Ok(()) => {
            if had_dest { let _ = fs::remove_file(&backup); }
            Ok(())
        }
        Err(_) => match fs::copy(src, dest) {
            Ok(_) => {
                let _ = fs::remove_file(src);
                if had_dest { let _ = fs::remove_file(&backup); }
                Ok(())
            }
            Err(error) => {
                if had_dest { let _ = fs::rename(&backup, dest); }
                Err(format!("Не удалось сохранить файл: {error}"))
            }
        },
    }
}
fn download_whole(app: &tauri::AppHandle, client: &reqwest::blocking::Client, url: &str, dest: &Path, component: &str, expected: Option<u64>) -> Result<(), String> {
    let part = part_path(dest);
    let mut last_error = String::new();
    for attempt in 1..=4u64 {
        if attempt > 1 { thread::sleep(Duration::from_secs(attempt - 1)); }
        let existing = file_len(&part);
        if let Some(total) = expected {
            if existing == total {
                replace_file(&part, dest)?;
                return Ok(());
            }
            if existing > total { let _ = fs::remove_file(&part); }
        }
        match download_whole_attempt(app, client, url, &part, component, expected) {
            Ok(()) => {
                if let Some(total) = expected {
                    if file_len(&part) != total { last_error = format!("Скачано {} из {} байт", file_len(&part), total); continue; }
                }
                replace_file(&part, dest)?;
                return Ok(());
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}
fn download_whole_attempt(app: &tauri::AppHandle, client: &reqwest::blocking::Client, url: &str, part: &Path, component: &str, expected: Option<u64>) -> Result<(), String> {
    let existing = file_len(part);
    let mut request = client.get(url).header(reqwest::header::ACCEPT_ENCODING, "identity");
    if existing > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={existing}-"));
    }
    let mut response = request.send().map_err(|e| format!("Ошибка сети: {e}"))?;
    let status = response.status();
    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing > 0 {
        let _ = fs::remove_file(part);
        return Err("Сервер не подтвердил докачку, начинаю заново".into());
    }
    let (file, mut downloaded, total) = if existing > 0 && status == reqwest::StatusCode::PARTIAL_CONTENT {
        let total = response.content_length().map(|length| length + existing).or(expected);
        (OpenOptions::new().append(true).open(part).map_err(|e| format!("Не удалось открыть временный файл: {e}"))?, existing, total)
    } else if status.is_success() {
        let total = response.content_length().or(expected);
        (File::create(part).map_err(|e| format!("Не удалось создать временный файл: {e}"))?, 0, total)
    } else {
        return Err(format!("HTTP {}", status.as_u16()));
    };
    emit_component(app, component, "download", downloaded, total.unwrap_or(0));
    let mut writer = BufWriter::with_capacity(256 * 1024, file);
    let mut buffer = vec![0u8; 256 * 1024];
    let mut last_emit = Instant::now();
    loop {
        let read = response.read(&mut buffer).map_err(|e| format!("Ошибка загрузки: {e}"))?;
        if read == 0 { break; }
        writer.write_all(&buffer[..read]).map_err(|e| format!("Ошибка записи: {e}"))?;
        downloaded += read as u64;
        if last_emit.elapsed() >= Duration::from_millis(120) {
            emit_component(app, component, "download", downloaded, total.unwrap_or(0));
            last_emit = Instant::now();
        }
    }
    writer.flush().map_err(|e| format!("Ошибка записи: {e}"))?;
    drop(writer);
    if let Some(total) = total {
        if downloaded != total { return Err(format!("Загрузка прервана: {downloaded} из {total} байт")); }
    }
    if let Some(total) = expected {
        if downloaded != total { return Err(format!("Загрузка прервана: {downloaded} из {total} байт")); }
    }
    emit_component(app, component, "download", downloaded, downloaded);
    Ok(())
}
fn download_range(app: &tauri::AppHandle, client: &reqwest::blocking::Client, url: &str, start: u64, end: u64, part: &Path, component: &str) -> Result<(), String> {
    let total = end - start + 1;
    let mut last_error = String::new();
    for attempt in 1..=4u64 {
        if attempt > 1 { thread::sleep(Duration::from_secs(attempt - 1)); }
        let existing = file_len(part);
        if existing == total { return Ok(()); }
        if existing > total { let _ = fs::remove_file(part); }
        match download_range_attempt(app, client, url, start, end, part, component) {
            Ok(()) => {
                if file_len(part) == total { return Ok(()); }
                last_error = format!("Скачано {} из {} байт", file_len(part), total);
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}
fn download_range_attempt(app: &tauri::AppHandle, client: &reqwest::blocking::Client, url: &str, start: u64, end: u64, part: &Path, component: &str) -> Result<(), String> {
    let total = end - start + 1;
    let existing = file_len(part);
    let from = start + existing;
    let mut response = client.get(url)
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .header(reqwest::header::RANGE, format!("bytes={from}-{end}"))
        .send()
        .map_err(|e| format!("Ошибка сети: {e}"))?;
    let status = response.status();
    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing == total { return Ok(()); }
    if status != reqwest::StatusCode::PARTIAL_CONTENT {
        return Err(format!("Сервер не отдал часть файла (HTTP {})", status.as_u16()));
    }
    let file = if existing > 0 {
        OpenOptions::new().append(true).open(part).map_err(|e| format!("Не удалось открыть временный файл: {e}"))?
    } else {
        File::create(part).map_err(|e| format!("Не удалось создать временный файл: {e}"))?
    };
    let mut writer = BufWriter::with_capacity(256 * 1024, file);
    let mut buffer = vec![0u8; 256 * 1024];
    let mut downloaded = existing;
    let mut last_emit = Instant::now();
    emit_component(app, component, "download", downloaded, total);
    loop {
        let read = response.read(&mut buffer).map_err(|e| format!("Ошибка загрузки: {e}"))?;
        if read == 0 { break; }
        writer.write_all(&buffer[..read]).map_err(|e| format!("Ошибка записи: {e}"))?;
        downloaded += read as u64;
        if last_emit.elapsed() >= Duration::from_millis(120) {
            emit_component(app, component, "download", downloaded, total);
            last_emit = Instant::now();
        }
    }
    writer.flush().map_err(|e| format!("Ошибка записи: {e}"))?;
    drop(writer);
    if downloaded != total { return Err(format!("Загрузка прервана: {downloaded} из {total} байт")); }
    emit_component(app, component, "download", downloaded, total);
    Ok(())
}
fn fetch_range(client: &reqwest::blocking::Client, url: &str, range: &str, expected: Option<u64>) -> Result<Vec<u8>, String> {
    let response = client.get(url)
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .header(reqwest::header::RANGE, range)
        .send()
        .map_err(|e| format!("Ошибка сети: {e}"))?;
    if response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        return Err(format!("Сервер не поддерживает докачку (HTTP {})", response.status().as_u16()));
    }
    let bytes = response.bytes().map_err(|e| format!("Ошибка загрузки: {e}"))?.to_vec();
    if let Some(total) = expected {
        if bytes.len() as u64 != total { return Err(format!("Получено {} из {} байт", bytes.len(), total)); }
    }
    Ok(bytes)
}
fn u16_at(bytes: &[u8], offset: usize) -> Result<u16, String> {
    let slice = bytes.get(offset..offset + 2).ok_or_else(|| "Повреждён ZIP-архив".to_string())?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}
fn u32_at(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let slice = bytes.get(offset..offset + 4).ok_or_else(|| "Повреждён ZIP-архив".to_string())?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}
fn parse_eocd(tail: &[u8]) -> Result<(u16, u64, u64), String> {
    let mut eocd = None;
    if tail.len() >= 22 {
        for i in (0..=tail.len() - 22).rev() {
            if tail[i] == 0x50 && tail[i + 1] == 0x4b && tail[i + 2] == 0x05 && tail[i + 3] == 0x06 {
                let comment_len = u16_at(tail, i + 20)? as usize;
                if i + 22 + comment_len == tail.len() { eocd = Some(i); break; }
            }
        }
    }
    let eocd = eocd.ok_or_else(|| "Не найден конец ZIP-архива".to_string())?;
    let entries = u16_at(tail, eocd + 10)?;
    let cd_size = u32_at(tail, eocd + 12)? as u64;
    let cd_offset = u32_at(tail, eocd + 16)? as u64;
    if entries == 0xFFFF || cd_size == u32::MAX as u64 || cd_offset == u32::MAX as u64 {
        return Err("ZIP64 не поддерживается".into());
    }
    Ok((entries, cd_size, cd_offset))
}
struct ZipEntryInfo { name: String, flags: u16, method: u16, crc: u32, compressed: u64, uncompressed: u64, local_offset: u64 }
fn parse_central_directory(bytes: &[u8], entries: u16) -> Result<Vec<ZipEntryInfo>, String> {
    let mut result = Vec::new();
    let mut position = 0usize;
    for _ in 0..entries {
        if u32_at(bytes, position)? != 0x02014b50 { return Err("Повреждён ZIP-архив".into()); }
        let flags = u16_at(bytes, position + 8)?;
        let method = u16_at(bytes, position + 10)?;
        let crc = u32_at(bytes, position + 16)?;
        let compressed = u32_at(bytes, position + 20)? as u64;
        let uncompressed = u32_at(bytes, position + 24)? as u64;
        let name_len = u16_at(bytes, position + 28)? as usize;
        let extra_len = u16_at(bytes, position + 30)? as usize;
        let comment_len = u16_at(bytes, position + 32)? as usize;
        let local_offset = u32_at(bytes, position + 42)? as u64;
        let name_end = position + 46 + name_len;
        let name = bytes.get(position + 46..name_end).ok_or_else(|| "Повреждён ZIP-архив".to_string())?;
        result.push(ZipEntryInfo { name: String::from_utf8_lossy(name).to_string(), flags, method, crc, compressed, uncompressed, local_offset });
        position = name_end + extra_len + comment_len;
    }
    Ok(result)
}
fn is_ffmpeg_exe(name: &str) -> bool {
    let normalized = name.replace('\\', "/").to_ascii_lowercase();
    normalized == "ffmpeg.exe" || normalized.ends_with("/ffmpeg.exe")
}
fn install_ffmpeg_partial(app: &tauri::AppHandle, client: &reqwest::blocking::Client, dir: &Path, ffmpeg: &Path) -> Result<String, String> {
    let tail = fetch_range(client, FFMPEG_ZIP_URL, "bytes=-131072", None)?;
    let (entries, cd_size, cd_offset) = parse_eocd(&tail)?;
    let directory = fetch_range(client, FFMPEG_ZIP_URL, &format!("bytes={cd_offset}-{}", cd_offset + cd_size - 1), Some(cd_size))?;
    let entry = parse_central_directory(&directory, entries)?.into_iter().find(|entry| is_ffmpeg_exe(&entry.name)).ok_or_else(|| "В архиве не найден ffmpeg.exe".to_string())?;
    if entry.flags & 1 != 0 { return Err("ZIP-архив зашифрован".into()); }
    if entry.method != 8 { return Err(format!("Неизвестный метод сжатия ZIP: {}", entry.method)); }
    if entry.compressed == 0 || entry.uncompressed == 0 { return Err("Некорректный размер файла в ZIP".into()); }
    let local = fetch_range(client, FFMPEG_ZIP_URL, &format!("bytes={}-{}", entry.local_offset, entry.local_offset + 29), Some(30))?;
    if u32_at(&local, 0)? != 0x04034b50 { return Err("Повреждён ZIP-архив".into()); }
    let name_len = u16_at(&local, 26)? as u64;
    let extra_len = u16_at(&local, 28)? as u64;
    let data_start = entry.local_offset + 30 + name_len + extra_len;
    let data_end = data_start + entry.compressed - 1;
    if data_end >= cd_offset { return Err("Некорректные границы файла в ZIP".into()); }
    let part = dir.join("ffmpeg.deflate.part");
    download_range(app, client, FFMPEG_ZIP_URL, data_start, data_end, &part, "ffmpeg")?;
    emit_component(app, "ffmpeg", "unpack", entry.compressed, entry.compressed);
    let temporary = dir.join("ffmpeg.new.exe");
    let _ = fs::remove_file(&temporary);
    let unpack_result = (|| -> Result<(), String> {
        let source = BufReader::with_capacity(256 * 1024, File::open(&part).map_err(|e| format!("Не удалось открыть скачанный FFmpeg: {e}"))?);
        let mut decoder = flate2::read::DeflateDecoder::new(source);
        let mut output = BufWriter::with_capacity(256 * 1024, File::create(&temporary).map_err(|e| format!("Не удалось создать ffmpeg.exe: {e}"))?);
        let mut crc = flate2::Crc::new();
        let mut buffer = vec![0u8; 256 * 1024];
        let mut copied = 0u64;
        loop {
            let read = decoder.read(&mut buffer).map_err(|e| format!("Ошибка распаковки FFmpeg: {e}"))?;
            if read == 0 { break; }
            crc.update(&buffer[..read]);
            output.write_all(&buffer[..read]).map_err(|e| format!("Ошибка записи FFmpeg: {e}"))?;
            copied += read as u64;
        }
        output.flush().map_err(|e| format!("Ошибка записи FFmpeg: {e}"))?;
        drop(output);
        if copied != entry.uncompressed { return Err(format!("Размер FFmpeg не совпал: {copied} из {}", entry.uncompressed)); }
        if crc.sum() != entry.crc { return Err("Контрольная сумма FFmpeg не совпала".into()); }
        Ok(())
    })();
    if let Err(error) = unpack_result {
        let _ = fs::remove_file(&temporary);
        let _ = fs::remove_file(&part);
        return Err(error);
    }
    let _ = fs::remove_file(&part);
    replace_file(&temporary, ffmpeg)?;
    let version = tool_version(ffmpeg, &["-version"]).map_err(|e| format!("FFmpeg скачан, но не запускается: {e}"))?;
    mark_ready(dir, "ffmpeg", ffmpeg, &version);
    emit_component(app, "ffmpeg", "done", entry.compressed, entry.compressed);
    Ok(version)
}
fn install_ffmpeg_full(app: &tauri::AppHandle, client: &reqwest::blocking::Client, dir: &Path, ffmpeg: &Path) -> Result<String, String> {
    let archive_path = dir.join("ffmpeg-full.zip");
    download_whole(app, client, FFMPEG_ZIP_URL, &archive_path, "ffmpeg", None)?;
    emit_component(app, "ffmpeg", "unpack", 0, 0);
    let mut archive = zip::ZipArchive::new(File::open(&archive_path).map_err(|e| format!("Не удалось открыть ZIP: {e}"))?).map_err(|e| format!("Не удалось прочитать ZIP: {e}"))?;
    let name = archive.file_names().filter_map(|name| name.ok()).find(|name| is_ffmpeg_exe(name)).map(|name| name.to_string()).ok_or_else(|| "В архиве не найден ffmpeg.exe".to_string())?;
    let temporary = dir.join("ffmpeg.new.exe");
    let _ = fs::remove_file(&temporary);
    let unpack_result = (|| -> Result<(), String> {
        let mut entry = archive.by_name(&name).map_err(|e| format!("Не удалось открыть ffmpeg.exe в ZIP: {e}"))?;
        let expected_size = entry.size();
        let expected_crc = entry.crc32();
        let mut output = BufWriter::with_capacity(256 * 1024, File::create(&temporary).map_err(|e| format!("Не удалось создать ffmpeg.exe: {e}"))?);
        let mut crc = flate2::Crc::new();
        let mut buffer = vec![0u8; 256 * 1024];
        let mut copied = 0u64;
        loop {
            let read = entry.read(&mut buffer).map_err(|e| format!("Ошибка распаковки FFmpeg: {e}"))?;
            if read == 0 { break; }
            crc.update(&buffer[..read]);
            output.write_all(&buffer[..read]).map_err(|e| format!("Ошибка записи FFmpeg: {e}"))?;
            copied += read as u64;
        }
        output.flush().map_err(|e| format!("Ошибка записи FFmpeg: {e}"))?;
        drop(output);
        if copied != expected_size { return Err(format!("Размер FFmpeg не совпал: {copied} из {expected_size}")); }
        if crc.sum() != expected_crc { return Err("Контрольная сумма FFmpeg не совпала".into()); }
        Ok(())
    })();
    drop(archive);
    if let Err(error) = unpack_result {
        let _ = fs::remove_file(&temporary);
        let _ = fs::remove_file(&archive_path);
        return Err(error);
    }
    let _ = fs::remove_file(&archive_path);
    let _ = fs::remove_file(dir.join("ffmpeg.deflate.part"));
    replace_file(&temporary, ffmpeg)?;
    let version = tool_version(ffmpeg, &["-version"]).map_err(|e| format!("FFmpeg скачан, но не запускается: {e}"))?;
    mark_ready(dir, "ffmpeg", ffmpeg, &version);
    emit_component(app, "ffmpeg", "done", 0, 0);
    Ok(version)
}
fn ensure_ytdlp(app: &tauri::AppHandle, client: &reqwest::blocking::Client, dir: &Path) -> Result<PathBuf, String> {
    let ytdlp = dir.join("yt-dlp.exe");
    if cached_version(dir, "yt-dlp", &ytdlp).is_some() { return Ok(ytdlp); }
    if ytdlp.exists() {
        if let Ok(version) = tool_version(&ytdlp, &["--version"]) {
            mark_ready(dir, "yt-dlp", &ytdlp, &version);
            return Ok(ytdlp);
        }
        let _ = fs::remove_file(&ytdlp);
    }
    let _ = fs::remove_file(part_path(&ytdlp));
    emit_component(app, "ytdlp", "check", 0, 0);
    download_whole(app, client, YTDLP_URL, &ytdlp, "ytdlp", None).map_err(|e| format!("Не удалось скачать yt-dlp: {e}"))?;
    emit_component(app, "ytdlp", "unpack", 0, 0);
    let version = tool_version(&ytdlp, &["--version"]).map_err(|e| format!("yt-dlp скачан, но не запускается: {e}"))?;
    mark_ready(dir, "yt-dlp", &ytdlp, &version);
    emit_component(app, "ytdlp", "done", 0, 0);
    Ok(ytdlp)
}
fn install_ffmpeg(app: &tauri::AppHandle, client: &reqwest::blocking::Client, dir: &Path, force: bool) -> Result<String, String> {
    let ffmpeg = dir.join("ffmpeg.exe");
    if !force {
        if cached_version(dir, "ffmpeg", &ffmpeg).is_some() { return Ok(String::new()); }
        if ffmpeg.exists() {
            if let Ok(version) = tool_version(&ffmpeg, &["-version"]) {
                mark_ready(dir, "ffmpeg", &ffmpeg, &version);
                return Ok(version);
            }
            let _ = fs::remove_file(&ffmpeg);
        }
    }
    let _ = fs::remove_file(dir.join("ffmpeg.zip"));
    let old_ffmpeg = dir.join("ffmpeg.exe.old");
    if !ffmpeg.exists() && old_ffmpeg.exists() {
        let _ = fs::rename(&old_ffmpeg, &ffmpeg);
    } else {
        let _ = fs::remove_file(&old_ffmpeg);
    }
    let _ = fs::remove_dir_all(dir.join("ffmpeg-temp"));
    emit_component(app, "ffmpeg", "check", 0, 0);
    let result = install_ffmpeg_partial(app, client, dir, &ffmpeg).or_else(|partial_error| {
        install_ffmpeg_full(app, client, dir, &ffmpeg).map_err(|full_error| format!("{partial_error}; резервная загрузка: {full_error}"))
    });
    match result {
        Ok(version) => Ok(version),
        Err(error) => { emit_component(app, "ffmpeg", "done", 0, 0); Err(error) }
    }
}
fn acquire_tools_lock(app: &tauri::AppHandle, dir: &Path) -> Result<File, String> {
    let path = dir.join(".tools.lock");
    let file = OpenOptions::new().create(true).read(true).write(true).open(&path).map_err(|e| format!("Не удалось открыть файл блокировки: {e}"))?;
    if file.try_lock_exclusive().is_err() {
        emit_component(app, "tools", "wait", 0, 0);
        file.lock_exclusive().map_err(|e| format!("Не удалось заблокировать папку компонентов: {e}"))?;
        emit_component(app, "tools", "done", 0, 0);
    }
    Ok(file)
}
fn ensure_tools_inner(app: &tauri::AppHandle, dir: &Path) -> Result<(PathBuf, PathBuf), String> {
    let _process_guard = acquire_tools_lock(app, dir)?;
    let _thread_guard = TOOLS_LOCK.lock().map_err(|e| e.to_string())?;
    let client = http_client()?;
    let (ytdlp_result, ffmpeg_result) = thread::scope(|scope| {
        let ytdlp = scope.spawn(|| ensure_ytdlp(app, &client, dir));
        let ffmpeg = scope.spawn(|| install_ffmpeg(app, &client, dir, false));
        (ytdlp.join(), ffmpeg.join())
    });
    let ytdlp_result = ytdlp_result.map_err(|_| "Загрузка yt-dlp завершилась с ошибкой".to_string())?;
    let ffmpeg_result = ffmpeg_result.map_err(|_| "Загрузка FFmpeg завершилась с ошибкой".to_string())?;
    match (ytdlp_result, ffmpeg_result) {
        (Err(ytdlp), Err(ffmpeg)) => Err(format!("yt-dlp: {ytdlp}; FFmpeg: {ffmpeg}")),
        (Err(ytdlp), _) => Err(ytdlp),
        (_, Err(ffmpeg)) => Err(ffmpeg),
        (Ok(ytdlp), Ok(_)) => Ok((ytdlp, dir.join("ffmpeg.exe"))),
    }
}
fn normalize_ffmpeg_version(line: &str) -> String {
    line.strip_prefix("ffmpeg version ").unwrap_or(line).split_whitespace().next().unwrap_or(line).to_string()
}
fn component_versions_inner(app: &tauri::AppHandle, dir: &Path) -> Result<ComponentVersions, String> {
    let (ytdlp, ffmpeg) = ensure_tools_inner(app, dir)?;
    let ytdlp_version = cached_version(dir, "yt-dlp", &ytdlp)
        .or_else(|| tool_version(&ytdlp, &["--version"]).ok())
        .unwrap_or_else(|| "неизвестно".into());
    let ffmpeg_line = cached_version(dir, "ffmpeg", &ffmpeg)
        .or_else(|| tool_version(&ffmpeg, &["-version"]).ok())
        .unwrap_or_else(|| "неизвестно".into());
    Ok(ComponentVersions { ytdlp: ytdlp_version, ffmpeg: normalize_ffmpeg_version(&ffmpeg_line) })
}
#[tauri::command]
async fn ensure_tools(app: tauri::AppHandle) -> Result<String, String> {
    let dir = tools_dir(&app)?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || ensure_tools_inner(&handle, &dir).map(|_| "yt-dlp и FFmpeg готовы".to_string())).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn get_component_versions(app: tauri::AppHandle) -> Result<ComponentVersions, String> {
    let dir = tools_dir(&app)?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || component_versions_inner(&handle, &dir)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn update_ytdlp(app: tauri::AppHandle) -> Result<String, String> {
    let dir = tools_dir(&app)?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (ytdlp, _) = ensure_tools_inner(&handle, &dir)?;
        let out = hidden_command(&ytdlp).arg("-U").output().map_err(|e| format!("Не удалось запустить yt-dlp: {e}"))?;
        let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)).trim().to_string();
        if out.status.success() {
            if let Ok(version) = tool_version(&ytdlp, &["--version"]) { mark_ready(&dir, "yt-dlp", &ytdlp, &version); }
            Ok(if text.is_empty() { "yt-dlp обновлён".to_string() } else { text })
        } else {
            Err(if text.is_empty() { "Не удалось обновить yt-dlp".to_string() } else { text })
        }
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn update_ffmpeg(app: tauri::AppHandle) -> Result<String, String> {
    let dir = tools_dir(&app)?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _process_guard = acquire_tools_lock(&handle, &dir)?;
        let _thread_guard = TOOLS_LOCK.lock().map_err(|e| e.to_string())?;
        let client = http_client()?;
        let version = install_ffmpeg(&handle, &client, &dir, true)?;
        Ok(normalize_ffmpeg_version(&version))
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn get_video_info(app: tauri::AppHandle, url: String) -> Result<VideoInfo, String> {
    if url.trim().is_empty() { return Err("Вставь ссылку на видео".into()); }
    let dir = tools_dir(&app)?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (exe, _) = ensure_tools_inner(&handle, &dir)?;
        let mut cmd = hidden_command(&exe);
        cmd.args(["--dump-single-json", "--no-warnings", "--no-playlist"]);
        add_network_args(&mut cmd, &url, false);
        let out = cmd.arg(&url).output().map_err(|e| e.to_string())?;
        if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).to_string()); }
        let v: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| format!("Не удалось разобрать ответ yt-dlp: {e}"))?;
        let mut formats = Vec::new();
        if let Some(arr) = v.get("formats").and_then(|x| x.as_array()) {
            for f in arr {
                if f.get("vcodec").and_then(|x| x.as_str()).unwrap_or("none") == "none" { continue; }
                formats.push(FormatInfo { format_id: f.get("format_id").and_then(|x| x.as_str()).unwrap_or("").to_string(), ext: f.get("ext").and_then(|x| x.as_str()).unwrap_or("").to_string(), height: f.get("height").and_then(|x| x.as_u64()).map(|x| x as u32), resolution: f.get("resolution").and_then(|x| x.as_str()).map(str::to_string), note: f.get("format_note").and_then(|x| x.as_str()).map(str::to_string) });
            }
        }
        formats.sort_by_key(|f| f.height.unwrap_or(0)); formats.dedup_by(|a,b| a.height == b.height && a.ext == b.ext);
        let duration = v.get("duration").and_then(|x| x.as_f64());
        let mut sizes: HashMap<String, HashMap<String, Option<u64>>> = HashMap::new();
        if let Some(arr) = v.get("formats").and_then(|x| x.as_array()) {
            let qualities = [("best", None), ("2160p", Some(2160)), ("1440p", Some(1440)), ("1080p", Some(1080)), ("720p", Some(720)), ("480p", Some(480)), ("360p", Some(360))];
            for container in ["mp4", "webm"] {
                let mut qmap = HashMap::new();
                for (q, limit) in qualities { qmap.insert(q.to_string(), estimate_size(arr, container, limit, duration)); }
                sizes.insert(container.to_string(), qmap);
            }
        }
        let audio_sizes = match v.get("formats").and_then(|x| x.as_array()) {
            Some(arr) => estimate_audio_sizes(arr, duration),
            None => estimate_audio_sizes(&[], duration),
        };
        let channel = v.get("channel").and_then(|x| x.as_str()).filter(|x| !x.trim().is_empty())
            .or_else(|| v.get("uploader").and_then(|x| x.as_str()).filter(|x| !x.trim().is_empty()))
            .or_else(|| v.get("uploader_id").and_then(|x| x.as_str()).filter(|x| !x.trim().is_empty()));
        Ok(VideoInfo { title: v.get("title").and_then(|x| x.as_str()).unwrap_or("Без названия").to_string(), duration, thumbnail: v.get("thumbnail").and_then(|x| x.as_str()).map(str::to_string), channel: channel.map(str::to_string), formats, sizes, audio_sizes })
    }).await.map_err(|e| e.to_string())?
}
static OUTPUT_MOVE_LOCK: Mutex<()> = Mutex::new(());

/// Makes a safe, human-readable suffix for a fragment download from its HH:MM:SS bounds.
fn clip_range_label(start: &str, end: &str) -> Option<String> {
    let clean = |value: &str| -> String {
        value.trim().chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '.' }).collect()
    };
    let start = clean(start);
    let end = clean(end);
    if start.is_empty() || end.is_empty() { None } else { Some(format!("[{start}-{end}]")) }
}

fn unique_destination(dir: &Path, file_name: &std::ffi::OsStr) -> PathBuf {
    let first = dir.join(file_name);
    if fs::symlink_metadata(&first).is_err() { return first; }
    let name = file_name.to_string_lossy();
    let path = Path::new(name.as_ref());
    let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| name.to_string());
    let ext = path.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    for n in 2..=9999u32 {
        let candidate = dir.join(format!("{stem} ({n}){ext}"));
        if fs::symlink_metadata(&candidate).is_err() { return candidate; }
    }
    dir.join(format!("{stem} ({}){ext}", std::process::id()))
}

/// Moves finished files out of the per-job staging folder. Existing files in the destination
/// folder are never overwritten: a ` (2)`, ` (3)`, ... suffix is chosen instead. This also works
/// when the existing file is locked by another program (yt-dlp would fail renaming over it).
fn move_work_files(work_dir: &Path, out_dir: &Path) -> Result<Vec<PathBuf>, String> {
    let _guard = OUTPUT_MOVE_LOCK.lock().map_err(|e| e.to_string())?;
    let mut files: Vec<PathBuf> = fs::read_dir(work_dir)
        .map_err(|e| format!("Не удалось прочитать временную папку: {e}"))?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_file())
        .collect();
    files.sort();
    let mut moved = Vec::new();
    for src in files {
        let Some(name) = src.file_name() else { continue };
        let mut dst = unique_destination(out_dir, name);
        let mut last_error = None;
        for attempt in 0..5 {
            match fs::rename(&src, &dst) {
                Ok(()) => { last_error = None; moved.push(dst); break; }
                Err(error) => {
                    last_error = Some(error);
                    thread::sleep(Duration::from_millis(80 * (attempt + 1)));
                    dst = unique_destination(out_dir, name);
                }
            }
        }
        if let Some(error) = last_error {
            return Err(format!("Не удалось сохранить файл «{}»: {error}", name.to_string_lossy()));
        }
    }
    Ok(moved)
}

fn is_media_file(path: &Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).unwrap_or_default();
    matches!(ext.as_str(), "mp4" | "mkv" | "webm" | "mov" | "avi" | "ts" | "mp3" | "m4a" | "opus" | "ogg" | "oga" | "wav" | "flac" | "aac")
}

/// Picks the main downloaded file (video/audio) among the files moved out of staging,
/// so "Открыть файл" opens the media rather than a subtitle or thumbnail.
fn primary_output(moved: &[PathBuf]) -> Option<PathBuf> {
    let mut media: Vec<&PathBuf> = moved.iter().filter(|path| is_media_file(path)).collect();
    if media.is_empty() { return moved.last().cloned(); }
    media.sort_by_key(|path| (fs::metadata(path).map(|m| m.len()).unwrap_or(0), path.file_name().map(|n| n.to_os_string())));
    media.pop().cloned()
}

/// Removes staging folders left behind by an earlier crashed or killed run. Folders touched
/// during the last six hours are kept, so a download running in another app instance is safe.
fn cleanup_stale_staging(out_dir: &Path, active: &[PathBuf]) {
    const MAX_AGE: Duration = Duration::from_secs(6 * 60 * 60);
    let Ok(entries) = fs::read_dir(out_dir) else { return; };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name.to_string_lossy().starts_with(".clipper-tmp-job-") { continue; }
        let path = entry.path();
        if active.iter().any(|p| p == &path) { continue; }
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) { continue; }
        let mut newest = entry.metadata().and_then(|m| m.modified()).unwrap_or(UNIX_EPOCH);
        if let Ok(children) = fs::read_dir(&path) {
            for child in children.flatten() {
                if let Ok(modified) = child.metadata().and_then(|m| m.modified()) {
                    if modified > newest { newest = modified; }
                }
            }
        }
        if now.duration_since(newest).map(|age| age >= MAX_AGE).unwrap_or(false) {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn emit_pipe<R: Read + Send + 'static>(pipe: R, app: tauri::AppHandle, job: String, work_prefix: String, out_prefix: String) {
    thread::spawn(move || {
        for line in BufReader::new(pipe).lines().flatten() {
            let line = if work_prefix.is_empty() { line } else {
                // Replace the staging folder with the real destination folder; handle the
                // separator explicitly so a drive root (e.g. `D:\`) does not lose its slash.
                let with_sep = line.replace(&format!("{work_prefix}\\"), &format!("{out_prefix}\\"));
                with_sep.replace(&format!("{work_prefix}/"), &format!("{out_prefix}/")).replace(&work_prefix, &out_prefix)
            };
            let _ = app.emit("download-output", serde_json::json!({"id": job, "line": line}));
        }
    });
}

#[derive(serde::Deserialize)] struct DownloadOptions { url: String, mode: String, quality: String, container: String, folder: String, start: Option<String>, end: Option<String>, exact: bool, subs: bool, thumb: bool, metadata: bool, sponsor: bool, playlist: bool }
#[tauri::command]
async fn start_download(app: tauri::AppHandle, state: State<'_, AppState>, options: DownloadOptions) -> Result<String, String> {
    if options.url.trim().is_empty() { return Err("Сначала вставь ссылку".into()); }
    let dir = tools_dir(&app)?;
    let handle = app.clone();
    let (exe, ffmpeg) = tauri::async_runtime::spawn_blocking(move || ensure_tools_inner(&handle, &dir)).await.map_err(|e| e.to_string())??;
    let out_dir = PathBuf::from(&options.folder); fs::create_dir_all(&out_dir).map_err(|e| format!("Не удалось создать папку: {e}"))?;
    let id = format!("job-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis());
    // Download into a per-job staging folder so yt-dlp never sees an existing output file:
    // otherwise it skips the download ("has already been downloaded") and its metadata
    // postprocessor can fail with WinError 5 while renaming over a file locked by another app.
    let work_dir = out_dir.join(format!(".clipper-tmp-{}", id));
    if fs::symlink_metadata(&work_dir).is_ok() { let _ = fs::remove_dir_all(&work_dir); }
    let active_staging: Vec<PathBuf> = state.staging.lock().map(|map| map.values().cloned().collect()).unwrap_or_default();
    cleanup_stale_staging(&out_dir, &active_staging);
    fs::create_dir_all(&work_dir).map_err(|e| format!("Не удалось создать временную папку: {e}"))?;
    state.staging.lock().map_err(|e| e.to_string())?.insert(id.clone(), work_dir.clone());
    let range_label = options.start.as_deref().zip(options.end.as_deref()).and_then(|(s, e)| clip_range_label(s, e));
    let template_name = match &range_label {
        Some(label) => format!("%(title)s {label}.%(ext)s"),
        None => "%(title)s.%(ext)s".to_string(),
    };
    let work_prefix = work_dir.to_string_lossy().to_string();
    let out_prefix = out_dir.to_string_lossy().trim_end_matches(|c| c == '\\' || c == '/').to_string();
    let mut cmd = hidden_command(&exe); cmd.arg("--newline").arg("--no-warnings").arg("--ffmpeg-location").arg(ffmpeg).arg("-o").arg(work_dir.join(template_name));
    add_network_args(&mut cmd, &options.url, true);
    if options.playlist { cmd.arg("--yes-playlist"); } else { cmd.arg("--no-playlist"); }
    if options.mode == "audio" { cmd.args(["-x", "--audio-format", &options.quality, "--audio-quality", "0"]); }
    else {
        let format = video_format(&options.quality, &options.container);
        let merge = if options.container == "webm" { "webm" } else { "mp4" };
        cmd.args(["-f", &format, "--merge-output-format", merge]);
    }
    if options.subs { cmd.args(["--write-subs", "--write-auto-subs", "--sub-langs", "all,-live_chat"]); }
    if options.thumb { cmd.arg("--embed-thumbnail"); }
    if options.metadata { cmd.arg("--embed-metadata"); }
    if options.sponsor { cmd.args(["--sponsorblock-remove", "all"]); }
    if let (Some(s), Some(e)) = (&options.start, &options.end) { if !s.is_empty() && !e.is_empty() { cmd.arg("--download-sections").arg(format!("*{}-{}", s, e)); if options.exact { cmd.arg("--force-keyframes-at-cuts"); } } }
    cmd.arg(&options.url).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            if let Ok(mut map) = state.staging.lock() { map.remove(&id); }
            let _ = fs::remove_dir_all(&work_dir);
            return Err(format!("Не удалось запустить yt-dlp: {e}"));
        }
    };
    let stdout = child.stdout.take(); let stderr = child.stderr.take();
    let child_arc = Arc::new(Mutex::new(child)); let cancel = Arc::new(AtomicBool::new(false));
    state.jobs.lock().map_err(|e| e.to_string())?.insert(id.clone(), cancel.clone()); state.children.lock().map_err(|e| e.to_string())?.insert(id.clone(), child_arc.clone());
    let app_handle = app.clone(); let job_id = id.clone(); let child_for_wait = child_arc.clone();
    thread::spawn(move || {
        if let Some(pipe) = stdout { emit_pipe(pipe, app_handle.clone(), job_id.clone(), work_prefix.clone(), out_prefix.clone()); }
        if let Some(pipe) = stderr { emit_pipe(pipe, app_handle.clone(), job_id.clone(), work_prefix, out_prefix); }
        let mut cancel_sent = false;
        let status = loop {
            if cancel.load(Ordering::Relaxed) && !cancel_sent {
                let pid = child_for_wait.lock().ok().map(|c| c.id());
                if let Some(pid) = pid { kill_process_tree(pid); }
                if let Ok(mut c) = child_for_wait.lock() { let _ = c.kill(); }
                cancel_sent = true;
            }
            let result = child_for_wait.lock().ok().and_then(|mut c| c.try_wait().ok().flatten());
            if let Some(s) = result { break Some(s); }
            thread::sleep(Duration::from_millis(250));
        };
        let cancelled = cancel.load(Ordering::Relaxed);
        let mut success = !cancelled && status.map(|s| s.success()).unwrap_or(false);
        let mut final_path: Option<String> = None;
        if success {
            match move_work_files(&work_dir, &out_dir) {
                Ok(moved) => {
                    final_path = primary_output(&moved).map(|p| p.to_string_lossy().to_string());
                    let _ = fs::remove_dir_all(&work_dir);
                }
                Err(error) => {
                    success = false;
                    let _ = app_handle.emit("download-output", serde_json::json!({"id": job_id, "line": format!("ERROR: {error}. Файл остался во временной папке: {}", work_dir.to_string_lossy())}));
                }
            }
        } else {
            let _ = fs::remove_dir_all(&work_dir);
        }
        if let Ok(mut staging) = app_handle.state::<AppState>().staging.lock() { staging.remove(&job_id); }
        if let Some(path) = &final_path {
            let _ = app_handle.emit("download-output", serde_json::json!({"id": job_id, "line": format!("[clipper] Файл сохранён: {path}")}));
        }
        let _=app_handle.emit("download-finished",serde_json::json!({"id":job_id,"success":success,"cancelled":cancelled,"filePath":final_path}));
    });
    Ok(id)
}
#[tauri::command]
fn cancel_download(state: State<'_, AppState>, id: String) -> Result<(), String> { if let Some(flag)=state.jobs.lock().map_err(|e|e.to_string())?.get(&id) { flag.store(true, Ordering::Relaxed); } Ok(()) }
#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() { return Err("Файл или папка не найдены".into()); }
    let p = PathBuf::from(trimmed);
    if !p.exists() { return Err("Файл или папка не найдены".into()); }
    #[cfg(windows)]
    {
        Command::new("explorer.exe").arg(&p).spawn().map_err(|e| format!("Не удалось открыть: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = p;
        Err("Открытие доступно только в Windows".into())
    }
}
#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() { return Err("Папка не найдена".into()); }
    let p = PathBuf::from(trimmed);
    #[cfg(windows)]
    {
        let mut cmd = Command::new("explorer.exe");
        if p.is_file() {
            cmd.raw_arg(format!("/select,\"{}\"", p.display()));
        } else if p.is_dir() {
            cmd.arg(&p);
        } else if let Some(parent) = p.parent().filter(|parent| parent.is_dir()) {
            cmd.arg(parent);
        } else {
            return Err("Папка не найдена".into());
        }
        cmd.spawn().map_err(|e| format!("Не удалось открыть: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = p;
        Err("Открытие доступно только в Windows".into())
    }
}
const WEBVIEW_CACHE_DIRS: &[&str] = &[
    "Default/Cache",
    "Default/Code Cache",
    "Default/GPUCache",
    "Default/DawnWebGPUCache",
    "Default/DawnGraphiteCache",
    "Default/Media Cache",
    "GPUPersistentCache",
    "ShaderCache",
    "GrShaderCache",
];
fn path_size(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else { return 0 };
    if meta.is_file() { return meta.len(); }
    if !meta.is_dir() { return 0; }
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() { total = total.saturating_add(path_size(&entry.path())); }
    }
    total
}
fn remove_tree_contents(path: &Path) {
    let Ok(entries) = fs::read_dir(path) else { return };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else { continue };
        let child = entry.path();
        if file_type.is_dir() {
            remove_tree_contents(&child);
            let _ = fs::remove_dir(&child);
        } else {
            let _ = fs::remove_file(&child);
        }
    }
}
fn is_tools_temp(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    (lower.starts_with("tmp") && lower.ends_with(".tmp"))
        || lower.ends_with(".part")
        || lower == "ffmpeg-temp"
        || lower == "ffmpeg-full.zip"
        || lower == "ffmpeg.zip"
        || lower == "ffmpeg.new.exe"
        || lower == "ffmpeg.exe.old"
}
fn is_updater_temp(name: &str) -> bool {
    (name.starts_with("ClipperClitor-") || name.starts_with("Clipper-")) && name.contains("-updater-")
}
/// Returns cache/temp paths to clean, with a flag telling whether to remove a directory itself
/// (WebView cache roots are kept so the running WebView can keep using them).
fn cache_targets(app: &tauri::AppHandle) -> Vec<(PathBuf, bool)> {
    let mut targets = Vec::new();
    if let Ok(local) = app.path().app_local_data_dir() {
        let webview = local.join("EBWebView");
        for rel in WEBVIEW_CACHE_DIRS {
            let mut path = webview.clone();
            for part in rel.split('/') { path.push(part); }
            if path.exists() { targets.push((path, false)); }
        }
    }
    if let Ok(tools) = tools_dir(app) {
        if let Ok(entries) = fs::read_dir(&tools) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if is_tools_temp(&name) { targets.push((entry.path(), true)); }
            }
        }
    }
    if let Ok(entries) = fs::read_dir(std::env::temp_dir()) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if is_updater_temp(&name) { targets.push((entry.path(), true)); }
        }
    }
    targets
}
fn cache_bytes(app: &tauri::AppHandle) -> u64 {
    cache_targets(app).iter().map(|(path, _)| path_size(path)).sum()
}
#[derive(Serialize)]
struct CacheClearResult {
    freed: u64,
    remaining: u64,
}
fn clear_cache_targets(app: &tauri::AppHandle) -> CacheClearResult {
    let targets = cache_targets(app);
    let before: u64 = targets.iter().map(|(path, _)| path_size(path)).sum();
    for (path, remove_dir_itself) in &targets {
        let Ok(meta) = fs::symlink_metadata(path) else { continue };
        if meta.is_dir() {
            remove_tree_contents(path);
            if *remove_dir_itself { let _ = fs::remove_dir(path); }
        } else {
            let _ = fs::remove_file(path);
        }
    }
    let after: u64 = targets.iter().map(|(path, _)| path_size(path)).sum();
    CacheClearResult { freed: before.saturating_sub(after), remaining: after }
}
#[tauri::command]
async fn get_cache_size(app: tauri::AppHandle) -> Result<u64, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || cache_bytes(&handle)).await.map_err(|e| e.to_string())
}
#[tauri::command]
async fn clear_cache(app: tauri::AppHandle) -> Result<CacheClearResult, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || clear_cache_targets(&handle)).await.map_err(|e| e.to_string())
}
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
fn stop_active_jobs(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(jobs) = state.jobs.lock() {
        for flag in jobs.values() { flag.store(true, Ordering::Relaxed); }
    }
    let children: Vec<Arc<Mutex<Child>>> = match state.children.lock() {
        Ok(children) => children.values().cloned().collect(),
        Err(_) => Vec::new(),
    };
    let pids: Vec<u32> = children.iter().filter_map(|child| child.lock().ok().map(|c| c.id())).collect();
    for pid in &pids {
        kill_process_tree(*pid);
    }
    // Quitting from the tray exits the process before the waiter threads can clean up, so remove
    // the per-job staging folders here once the killed yt-dlp processes release their handles.
    let staging: Vec<PathBuf> = match state.staging.lock() {
        Ok(map) => map.values().cloned().collect(),
        Err(_) => Vec::new(),
    };
    if staging.is_empty() { return; }
    for _ in 0..20 {
        let any_running = children.iter().any(|child| child.lock().ok().and_then(|mut c| c.try_wait().ok().flatten()).is_none());
        if !any_running { break; }
        thread::sleep(Duration::from_millis(100));
    }
    for dir in staging {
        for _ in 0..10 {
            if fs::remove_dir_all(&dir).is_ok() || !dir.exists() { break; }
            thread::sleep(Duration::from_millis(100));
        }
    }
}
fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "tray-open", "Открыть ClipperClitor", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "tray-quit", "Выход", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open_item, &separator, &quit_item])?;
    TrayIconBuilder::with_id("clipper-tray")
        .icon(tauri::include_image!("icons/32x32.png"))
        .tooltip("ClipperClitor — загрузчик видео")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-open" => show_main_window(app),
            "tray-quit" => {
                stop_active_jobs(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .setup(|app| {
            setup_tray(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![ensure_tools,get_video_info,start_download,cancel_download,get_component_versions,update_ytdlp,update_ffmpeg,open_path,reveal_path,get_cache_size,clear_cache])
        .run(tauri::generate_context!()).expect("error while running tauri application");
}

#[cfg(test)]
mod download_tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "clipper-test-{}-{}-{}",
            tag,
            std::process::id(),
            NEXT_DIR.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn fragment_range_label_is_filename_safe() {
        assert_eq!(clip_range_label("00:55:43", "00:55:55").as_deref(), Some("[00.55.43-00.55.55]"));
        assert_eq!(clip_range_label("", "00:00:10"), None);
        assert_eq!(clip_range_label("00:00:01", "00:00:02"), Some("[00.00.01-00.00.02]".into()));
    }

    #[test]
    fn unique_destination_never_overwrites_existing_files() {
        let dir = temp_dir("unique");
        fs::write(dir.join("Video.mp4"), b"old").unwrap();
        assert_eq!(unique_destination(&dir, std::ffi::OsStr::new("Video.mp4")), dir.join("Video (2).mp4"));
        fs::write(dir.join("Video (2).mp4"), b"old2").unwrap();
        assert_eq!(unique_destination(&dir, std::ffi::OsStr::new("Video.mp4")), dir.join("Video (3).mp4"));
        assert_eq!(unique_destination(&dir, std::ffi::OsStr::new("Other.mp4")), dir.join("Other.mp4"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_work_files_keeps_existing_file_and_moves_new_one() {
        let dir = temp_dir("move");
        let out = dir.join("out");
        let work = dir.join("work");
        fs::create_dir_all(&out).unwrap();
        fs::create_dir_all(&work).unwrap();
        fs::write(out.join("Clip.mp4"), b"existing").unwrap();
        fs::write(work.join("Clip.mp4"), b"new").unwrap();
        fs::write(work.join("Clip.en.vtt"), b"subs").unwrap();
        let moved = move_work_files(&work, &out).unwrap();
        assert_eq!(moved.len(), 2);
        assert!(moved.contains(&out.join("Clip (2).mp4")));
        assert!(moved.contains(&out.join("Clip.en.vtt")));
        assert_eq!(fs::read(out.join("Clip.mp4")).unwrap(), b"existing");
        assert_eq!(fs::read(out.join("Clip (2).mp4")).unwrap(), b"new");
        assert_eq!(fs::read(out.join("Clip.en.vtt")).unwrap(), b"subs");
        assert!(fs::read_dir(&work).unwrap().next().is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn primary_output_prefers_media_over_subtitles_and_thumbnails() {
        let moved = vec![
            PathBuf::from("C:/out/Clip (2).mp4"),
            PathBuf::from("C:/out/Clip.en.vtt"),
            PathBuf::from("C:/out/Clip.ru.vtt"),
            PathBuf::from("C:/out/Clip.jpg"),
        ];
        assert_eq!(primary_output(&moved), Some(PathBuf::from("C:/out/Clip (2).mp4")));
        let audio_only = vec![PathBuf::from("C:/out/Song.opus"), PathBuf::from("C:/out/Song.en.srt")];
        assert_eq!(primary_output(&audio_only), Some(PathBuf::from("C:/out/Song.opus")));
        assert_eq!(primary_output(&[]), None);
    }

    #[test]
    fn cleanup_stale_staging_keeps_fresh_and_active_folders() {
        let dir = temp_dir("stale");
        let fresh = dir.join(".clipper-tmp-job-1");
        let unrelated = dir.join("normal-folder");
        fs::create_dir_all(&fresh).unwrap();
        fs::create_dir_all(&unrelated).unwrap();
        fs::write(fresh.join("Video.mp4.part"), b"partial").unwrap();
        cleanup_stale_staging(&dir, &[]);
        assert!(fresh.exists(), "fresh staging folder must survive cleanup");
        cleanup_stale_staging(&dir, &[fresh.clone()]);
        assert!(fresh.exists());
        assert!(unrelated.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
