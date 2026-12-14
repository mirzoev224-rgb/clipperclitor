#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde::Serialize;
use std::{collections::HashMap, fs, io::{BufRead, BufReader}, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{Arc, Mutex, OnceLock, atomic::{AtomicBool, Ordering}}, thread, time::Duration};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use tauri::{Emitter, Manager, State};

static TOOLS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

#[derive(Default)]
struct AppState { jobs: Mutex<HashMap<String, Arc<AtomicBool>>>, children: Mutex<HashMap<String, Arc<Mutex<Child>>>> }
#[derive(Serialize)] struct VideoInfo { title: String, duration: Option<f64>, thumbnail: Option<String>, formats: Vec<FormatInfo> }
#[derive(Serialize)] struct FormatInfo { format_id: String, ext: String, height: Option<u32>, resolution: Option<String>, note: Option<String> }
#[derive(Serialize)] struct ComponentVersions { ytdlp: String, ffmpeg: String }

fn tools_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = base.join("tools"); fs::create_dir_all(&dir).map_err(|e| e.to_string())?; Ok(dir)
}
fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
fn powershell_command(script: &str) -> Command {
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", script]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}
fn run_powershell_once(script: &str) -> Result<String, String> {
    let output = powershell_command(script).output().map_err(|e| format!("Не удалось запустить PowerShell: {e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if output.status.success() {
        return Ok(stdout);
    }
    let details = if stderr.is_empty() { stdout } else { stderr };
    let suffix = if details.is_empty() { String::new() } else { format!(": {details}") };
    Err(format!("PowerShell завершился с кодом {}{}", output.status, suffix))
}
fn run_powershell(script: &str) -> Result<String, String> {
    let mut last_error = String::new();
    for attempt in 1..=2 {
        match run_powershell_once(script) {
            Ok(output) => return Ok(output),
            Err(error) => {
                last_error = error;
                if attempt < 2 { thread::sleep(Duration::from_secs(2)); }
            }
        }
    }
    Err(last_error)
}
fn download_script(url: &str, dest: &Path) -> String {
    let part = dest.with_extension("part");
    format!(
        "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; \
         $tmp={}; $dst={}; Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; \
         Invoke-WebRequest -UseBasicParsing -Uri {} -OutFile $tmp; \
         Move-Item -LiteralPath $tmp -Destination $dst -Force",
        ps_quote(&part.to_string_lossy()),
        ps_quote(&dest.to_string_lossy()),
        ps_quote(url)
    )
}
fn tool_version(exe: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new(exe).args(args).output().map_err(|e| e.to_string())?;
    if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().to_string()); }
    Ok(String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or("").trim().to_string())
}
fn ensure_ytdlp(dir: &Path) -> Result<PathBuf, String> {
    let ytdlp = dir.join("yt-dlp.exe");
    if ytdlp.exists() && tool_version(&ytdlp, &["--version"]).is_ok() {
        return Ok(ytdlp);
    }
    let _ = fs::remove_file(&ytdlp);
    let url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
    run_powershell(&download_script(url, &ytdlp)).map_err(|e| format!("Не удалось скачать yt-dlp: {e}"))?;
    tool_version(&ytdlp, &["--version"]).map_err(|e| format!("yt-dlp скачан, но не запускается: {e}"))?;
    Ok(ytdlp)
}
fn install_ffmpeg(dir: &Path, force: bool) -> Result<(), String> {
    let ffmpeg = dir.join("ffmpeg.exe");
    if !force && ffmpeg.exists() && tool_version(&ffmpeg, &["-version"]).is_ok() {
        return Ok(());
    }
    let _ = fs::remove_file(&ffmpeg);
    let zip = dir.join("ffmpeg.zip");
    let extract = dir.join("ffmpeg-temp");
    let script = format!(
        "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; \
         $zip={}; $extract={}; $dst={}; \
         Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue; \
         Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue; \
         Invoke-WebRequest -UseBasicParsing -Uri {} -OutFile $zip; \
         Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force; \
         $f=Get-ChildItem -Path $extract -Filter ffmpeg.exe -Recurse | Select-Object -First 1; \
         Copy-Item -LiteralPath $f.FullName -Destination $dst -Force; \
         Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue; \
         Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue",
        ps_quote(&zip.to_string_lossy()),
        ps_quote(&extract.to_string_lossy()),
        ps_quote(&ffmpeg.to_string_lossy()),
        ps_quote("https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip")
    );
    run_powershell(&script).map_err(|e| format!("Не удалось установить FFmpeg: {e}"))?;
    tool_version(&ffmpeg, &["-version"]).map_err(|e| format!("FFmpeg скачан, но не запускается: {e}"))?;
    Ok(())
}
fn ensure_tools_inner(dir: &Path) -> Result<(PathBuf, PathBuf), String> {
    let _guard = TOOLS_LOCK.get_or_init(|| Mutex::new(())).lock().map_err(|e| e.to_string())?;
    let ytdlp = ensure_ytdlp(dir)?;
    install_ffmpeg(dir, false)?;
    Ok((ytdlp, dir.join("ffmpeg.exe")))
}
fn component_versions_inner(dir: &Path) -> Result<ComponentVersions, String> {
    let (ytdlp, ffmpeg) = ensure_tools_inner(dir)?;
    let ytdlp_version = tool_version(&ytdlp, &["--version"]).unwrap_or_else(|_| "неизвестно".into());
    let ffmpeg_line = tool_version(&ffmpeg, &["-version"]).unwrap_or_else(|_| "неизвестно".into());
    let ffmpeg_version = ffmpeg_line.strip_prefix("ffmpeg version ").unwrap_or(&ffmpeg_line).split_whitespace().next().unwrap_or(&ffmpeg_line).to_string();
    Ok(ComponentVersions { ytdlp: ytdlp_version, ffmpeg: ffmpeg_version })
}
#[tauri::command]
async fn ensure_tools(app: tauri::AppHandle) -> Result<String, String> {
    let dir = tools_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || ensure_tools_inner(&dir).map(|_| "yt-dlp и FFmpeg готовы".to_string())).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn get_component_versions(app: tauri::AppHandle) -> Result<ComponentVersions, String> {
    let dir = tools_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || component_versions_inner(&dir)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn update_ytdlp(app: tauri::AppHandle) -> Result<String, String> {
    let dir = tools_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (ytdlp, _) = ensure_tools_inner(&dir)?;
        let out = Command::new(ytdlp).arg("-U").output().map_err(|e| format!("Не удалось запустить yt-dlp: {e}"))?;
        let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)).trim().to_string();
        if out.status.success() { Ok(if text.is_empty() { "yt-dlp обновлён".to_string() } else { text }) }
        else { Err(if text.is_empty() { "Не удалось обновить yt-dlp".to_string() } else { text }) }
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn update_ffmpeg(app: tauri::AppHandle) -> Result<String, String> {
    let dir = tools_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        {
            let _guard = TOOLS_LOCK.get_or_init(|| Mutex::new(())).lock().map_err(|e| e.to_string())?;
            install_ffmpeg(&dir, true)?;
        }
        Ok(component_versions_inner(&dir)?.ffmpeg)
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn get_video_info(app: tauri::AppHandle, url: String) -> Result<VideoInfo, String> {
    if url.trim().is_empty() { return Err("Вставь ссылку на видео".into()); }
    let dir = tools_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (exe, _) = ensure_tools_inner(&dir)?;
        let out = Command::new(exe).args(["--dump-single-json", "--no-warnings", "--no-playlist", &url]).output().map_err(|e| e.to_string())?;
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
        Ok(VideoInfo { title: v.get("title").and_then(|x| x.as_str()).unwrap_or("Без названия").to_string(), duration: v.get("duration").and_then(|x| x.as_f64()), thumbnail: v.get("thumbnail").and_then(|x| x.as_str()).map(str::to_string), formats })
    }).await.map_err(|e| e.to_string())?
}
#[derive(serde::Deserialize)] struct DownloadOptions { url: String, mode: String, quality: String, folder: String, start: Option<String>, end: Option<String>, exact: bool, subs: bool, thumb: bool, metadata: bool, sponsor: bool }
#[tauri::command]
async fn start_download(app: tauri::AppHandle, state: State<'_, AppState>, options: DownloadOptions) -> Result<String, String> {
    if options.url.trim().is_empty() { return Err("Сначала вставь ссылку".into()); }
    let dir = tools_dir(&app)?; let (exe, ffmpeg) = ensure_tools_inner(&dir)?;
    let out_dir = PathBuf::from(&options.folder); fs::create_dir_all(&out_dir).map_err(|e| format!("Не удалось создать папку: {e}"))?;
    let id = format!("job-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis());
    let mut cmd = Command::new(exe); cmd.arg("--newline").arg("--no-warnings").arg("--ffmpeg-location").arg(ffmpeg).arg("-o").arg(out_dir.join("%(title)s.%(ext)s"));
    if options.mode == "audio" { cmd.args(["-x", "--audio-format", &options.quality, "--audio-quality", "0"]); }
    else { let format = match options.quality.as_str() { "2160p" => "bestvideo[height<=2160]+bestaudio/best[height<=2160]", "1440p" => "bestvideo[height<=1440]+bestaudio/best[height<=1440]", "1080p" => "bestvideo[height<=1080]+bestaudio/best[height<=1080]", "720p" => "bestvideo[height<=720]+bestaudio/best[height<=720]", "480p" => "bestvideo[height<=480]+bestaudio/best[height<=480]", "360p" => "bestvideo[height<=360]+bestaudio/best[height<=360]", _ => "bestvideo+bestaudio/best" }; cmd.args(["-f", format]); }
    if options.subs { cmd.args(["--write-subs", "--write-auto-subs", "--sub-langs", "all,-live_chat"]); }
    if options.thumb { cmd.arg("--embed-thumbnail"); }
    if options.metadata { cmd.arg("--embed-metadata"); }
    if options.sponsor { cmd.args(["--sponsorblock-remove", "all"]); }
    if let (Some(s), Some(e)) = (&options.start, &options.end) { if !s.is_empty() && !e.is_empty() { cmd.arg("--download-sections").arg(format!("*{}-{}", s, e)); if options.exact { cmd.arg("--force-keyframes-at-cuts"); } } }
    cmd.arg(&options.url).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Не удалось запустить yt-dlp: {e}"))?;
    let stdout = child.stdout.take(); let stderr = child.stderr.take();
    let child_arc = Arc::new(Mutex::new(child)); let cancel = Arc::new(AtomicBool::new(false));
    state.jobs.lock().map_err(|e| e.to_string())?.insert(id.clone(), cancel.clone()); state.children.lock().map_err(|e| e.to_string())?.insert(id.clone(), child_arc.clone());
    let app_handle = app.clone(); let job_id = id.clone(); let child_for_wait = child_arc.clone();
    thread::spawn(move || {
        let read_pipe = |pipe: Option<std::process::ChildStdout>, event: &'static str, app: tauri::AppHandle, job: String| { if let Some(pipe)=pipe { thread::spawn(move || { for line in BufReader::new(pipe).lines().flatten() { let _=app.emit(event, serde_json::json!({"id":job,"line":line})); } }); } };
        read_pipe(stdout, "download-output", app_handle.clone(), job_id.clone());
        if let Some(pipe)=stderr { let a=app_handle.clone(); let j=job_id.clone(); thread::spawn(move || { for line in BufReader::new(pipe).lines().flatten() { let _=a.emit("download-output", serde_json::json!({"id":j,"line":line})); } }); }
        let status = loop { if cancel.load(Ordering::Relaxed) { if let Ok(mut c)=child_for_wait.lock() { let _=c.kill(); } }
            let result = child_for_wait.lock().ok().and_then(|mut c| c.try_wait().ok().flatten()); if let Some(s)=result { break Some(s); } thread::sleep(Duration::from_millis(250)); };
        let success=status.map(|s|s.success()).unwrap_or(false); let _=app_handle.emit("download-finished",serde_json::json!({"id":job_id,"success":success}));
    });
    Ok(id)
}
#[tauri::command]
fn cancel_download(state: State<'_, AppState>, id: String) -> Result<(), String> { if let Some(flag)=state.jobs.lock().map_err(|e|e.to_string())?.get(&id) { flag.store(true, Ordering::Relaxed); } Ok(()) }
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![ensure_tools,get_video_info,start_download,cancel_download,get_component_versions,update_ytdlp,update_ffmpeg])
        .run(tauri::generate_context!()).expect("error while running tauri application");
}
