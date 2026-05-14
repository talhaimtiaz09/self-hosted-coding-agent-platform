//! Real PTY-backed terminals for the `/pty/*` OpenCode endpoints.
//!
//! Backed by `portable-pty` (which wraps `forkpty(3)` on Unix). Each terminal
//! is a real bash child with a kernel PTY, so curses apps, signals, colors,
//! and resize all work — same feel as VSCode's integrated terminal.
//!
//! ## Wire protocol (reverse-engineered from the opencode-web bundle)
//!
//! - `POST /pty` — spawn shell, return a `Pty` (id/title/command/args/cwd/status/pid).
//! - `GET /pty/:id` — return current `Pty`, or 404 if it's been deleted.
//! - `PUT /pty/:id` — body `{ size: {cols, rows} }`, resizes the PTY.
//! - `DELETE /pty/:id` — kill the child, drop the entry.
//! - `POST /pty/:id/connect-token` — returns a token (unused; same-origin only).
//! - `GET /pty/:id/connect?cursor=N` — WebSocket. The client sends a `cursor`
//!   on every reconnect; the server replays buffered output past that point
//!   so the user keeps their scrollback across page reloads.
//!
//! WS message types:
//! - Server → client:
//!   - Text frame = raw PTY output (xterm.js writes it directly).
//!   - Binary frame starting with `0x00` = JSON `{cursor: n}` cursor-sync. The
//!     client uses this to know how many bytes it's caught up to.
//! - Client → server:
//!   - Text frame = bytes the user typed.

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures::{SinkExt, StreamExt};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, NativePtySystem, PtySize, PtySystem};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc, Mutex as TokioMutex};
use tracing::{info, warn};

use crate::{internal_error, not_found, now_ms, AdapterState};

/// Replay buffer cap. 256 KiB is enough to cover a "back-of-the-tab" reload
/// without leaking memory on long-running terminals.
const LOG_CAP_BYTES: usize = 256 * 1024;
/// Broadcast queue depth per terminal. If a slow WS consumer falls behind,
/// it gets a `Lagged` error and the WS task re-syncs from the replay buffer
/// rather than dropping the connection.
const BROADCAST_CAP: usize = 512;
const DEFAULT_COLS: u16 = 120;
const DEFAULT_ROWS: u16 = 32;

pub struct PtyManager {
    /// id → entry. Wrapped in a single mutex; terminal lookups are rare and
    /// short, so contention is a non-issue.
    entries: TokioMutex<HashMap<String, Arc<PtyEntry>>>,
}

impl PtyManager {
    pub fn new() -> Self {
        Self {
            entries: TokioMutex::new(HashMap::new()),
        }
    }
}

/// One chunk read from the PTY. We broadcast these to attached WS clients
/// and also append to the replay buffer. `end_cursor` is the value AFTER
/// the chunk's bytes have been accounted for — clients can use it to dedupe
/// against their own cursor on the boundary between replay and live stream.
#[derive(Clone)]
struct OutputChunk {
    end_cursor: u64,
    data: Arc<Vec<u8>>,
}

struct PtyEntry {
    id: String,
    title: String,
    command: String,
    args: Vec<String>,
    cwd: String,
    pid: u32,

    output_tx: broadcast::Sender<OutputChunk>,
    /// Total bytes the PTY has produced since spawn (monotonic).
    cursor: AtomicU64,
    log: StdMutex<LogBuf>,

    /// Kept so we can `resize()`. `MasterPty::resize` only needs `&self`,
    /// but we still wrap in a mutex to coordinate with `take_writer`.
    master: TokioMutex<Box<dyn MasterPty + Send>>,
    input_tx: mpsc::UnboundedSender<Vec<u8>>,

    alive: AtomicBool,
    exit_code: StdMutex<Option<i32>>,
    /// Handle for killing the child on DELETE. Taken (and consumed) once.
    killer: StdMutex<Option<Box<dyn ChildKiller + Send>>>,
}

/// Ring buffer of recent PTY output. Stores up to `LOG_CAP_BYTES`; when the
/// buffer overflows we drop bytes from the front and advance `base_cursor`
/// so the absolute cursor positions stay aligned with the producer.
struct LogBuf {
    base_cursor: u64,
    data: VecDeque<u8>,
}

impl LogBuf {
    fn new() -> Self {
        Self {
            base_cursor: 0,
            data: VecDeque::with_capacity(LOG_CAP_BYTES),
        }
    }

    fn push(&mut self, bytes: &[u8]) {
        self.data.extend(bytes);
        while self.data.len() > LOG_CAP_BYTES {
            self.data.pop_front();
            self.base_cursor += 1;
        }
    }

    /// Return the bytes the caller is missing (everything since `requested`)
    /// plus the current cursor. Best-effort — if the requested cursor is
    /// older than what we still have in the buffer, the caller gets only
    /// what's in the buffer.
    fn snapshot_from(&self, requested: u64) -> (Vec<u8>, u64) {
        let current = self.base_cursor + self.data.len() as u64;
        if requested >= current {
            return (Vec::new(), current);
        }
        let start_in_buf = requested.max(self.base_cursor) - self.base_cursor;
        let slice: Vec<u8> = self
            .data
            .iter()
            .skip(start_in_buf as usize)
            .copied()
            .collect();
        (slice, current)
    }
}

impl PtyEntry {
    fn status_str(&self) -> &'static str {
        if self.alive.load(Ordering::Acquire) {
            "running"
        } else {
            "exited"
        }
    }

    fn info(&self) -> Value {
        json!({
            "id": self.id,
            "title": self.title,
            "command": self.command,
            "args": self.args,
            "cwd": self.cwd,
            "status": self.status_str(),
            "pid": self.pid,
        })
    }
}

// ---------------------------------------------------------------------------
// HTTP request bodies + query params
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct CreateBody {
    title: Option<String>,
    command: Option<String>,
    args: Option<Vec<String>>,
    cwd: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    directory: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DirectoryQuery {
    directory: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ResizeBody {
    size: Option<Size>,
    cols: Option<u16>,
    rows: Option<u16>,
}

#[derive(Debug, Deserialize)]
pub struct Size {
    cols: u16,
    rows: u16,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct ConnectQuery {
    cursor: Option<u64>,
    directory: Option<String>,
    auth_token: Option<String>,
}

// ---------------------------------------------------------------------------
// HTTP handlers
// ---------------------------------------------------------------------------

pub async fn list(State(state): State<Arc<AdapterState>>) -> Response {
    let entries = state.pty.entries.lock().await;
    let infos: Vec<Value> = entries.values().map(|e| e.info()).collect();
    (StatusCode::OK, Json(json!(infos))).into_response()
}

pub async fn shells() -> Response {
    // OpenCode UI uses this for the shell picker. We return whatever's on
    // disk in the container so the picker isn't empty.
    let candidates = ["/bin/bash", "/bin/zsh", "/usr/bin/fish", "/bin/sh"];
    let found: Vec<&str> = candidates
        .iter()
        .copied()
        .filter(|p| std::path::Path::new(p).exists())
        .collect();
    (StatusCode::OK, Json(json!(found))).into_response()
}

pub async fn create(
    State(state): State<Arc<AdapterState>>,
    Query(q): Query<DirectoryQuery>,
    body: Option<Json<CreateBody>>,
) -> Response {
    let body = body.map(|j| j.0).unwrap_or_default();

    // cwd preference: body.cwd > body.directory > query.directory > /data.
    // The UI sends `directory` as the active project; we want the shell to
    // land there so the user can run `ls` and see their files.
    let cwd_pref = body
        .cwd
        .clone()
        .or_else(|| body.directory.clone())
        .or_else(|| q.directory.clone())
        .unwrap_or_else(|| "/data".to_string());
    let cwd = if std::path::Path::new(&cwd_pref).is_dir() {
        cwd_pref
    } else {
        "/data".to_string()
    };

    let command = body.command.unwrap_or_else(|| {
        if std::path::Path::new("/bin/bash").exists() {
            "/bin/bash".to_string()
        } else {
            "/bin/sh".to_string()
        }
    });
    let args = body.args.unwrap_or_default();
    let cols = body.cols.unwrap_or(DEFAULT_COLS);
    let rows = body.rows.unwrap_or(DEFAULT_ROWS);

    let pty_system = NativePtySystem::default();
    let pair = match pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(p) => p,
        Err(err) => return internal_error(format!("openpty failed: {err}")),
    };

    let mut cmd_builder = CommandBuilder::new(&command);
    for a in &args {
        cmd_builder.arg(a);
    }
    cmd_builder.cwd(&cwd);
    cmd_builder.env("TERM", "xterm-256color");
    // Inherit a minimal env so prompts, aliases, and PATH work.
    for var in ["HOME", "USER", "PATH", "LANG", "LC_ALL", "LC_CTYPE"] {
        if let Ok(value) = std::env::var(var) {
            cmd_builder.env(var, value);
        }
    }

    let mut child = match pair.slave.spawn_command(cmd_builder) {
        Ok(c) => c,
        Err(err) => return internal_error(format!("spawn failed: {err}")),
    };
    let pid = child.process_id().unwrap_or(0);
    let killer = child.clone_killer();
    // Drop our copy of the slave fd; the child has its own. Keeping ours
    // would prevent EOF on the master read side when the child exits.
    drop(pair.slave);

    let reader = match pair.master.try_clone_reader() {
        Ok(r) => r,
        Err(err) => return internal_error(format!("try_clone_reader failed: {err}")),
    };
    let writer = match pair.master.take_writer() {
        Ok(w) => w,
        Err(err) => return internal_error(format!("take_writer failed: {err}")),
    };

    let id = state.next_id("pty_");
    let title = body.title.unwrap_or_else(|| format!("Terminal {pid}"));

    let (output_tx, _) = broadcast::channel::<OutputChunk>(BROADCAST_CAP);
    let (input_tx, input_rx) = mpsc::unbounded_channel::<Vec<u8>>();

    let entry = Arc::new(PtyEntry {
        id: id.clone(),
        title: title.clone(),
        command: command.clone(),
        args: args.clone(),
        cwd: cwd.clone(),
        pid,
        output_tx: output_tx.clone(),
        cursor: AtomicU64::new(0),
        log: StdMutex::new(LogBuf::new()),
        master: TokioMutex::new(pair.master),
        input_tx,
        alive: AtomicBool::new(true),
        exit_code: StdMutex::new(None),
        killer: StdMutex::new(Some(killer)),
    });

    {
        let mut entries = state.pty.entries.lock().await;
        entries.insert(id.clone(), entry.clone());
    }

    // Reader thread: blocking read from the PTY master, append to ring
    // buffer, broadcast each chunk. Std thread (not tokio) because the
    // underlying `Read` is blocking and we want a dedicated kernel thread.
    let reader_entry = entry.clone();
    std::thread::spawn(move || run_reader(reader, reader_entry));

    // Writer thread: pulls from the mpsc and writes to the PTY master.
    // Also blocking — own thread.
    let writer_entry = entry.clone();
    std::thread::spawn(move || run_writer(writer, input_rx, writer_entry));

    // Child waiter: blocks until the bash process exits, then marks the
    // entry exited and emits `pty.exited`. Without this the UI never knows
    // a terminal died (e.g. user typed `exit`).
    let waiter_entry = entry.clone();
    let waiter_state = state.clone();
    tokio::task::spawn_blocking(move || {
        let exit = child.wait().ok().map(|s| s.exit_code() as i32);
        waiter_entry.alive.store(false, Ordering::Release);
        if let Ok(mut g) = waiter_entry.exit_code.lock() {
            *g = exit;
        }
        waiter_state.emit_event(json!({
            "type": "pty.exited",
            "properties": {
                "id": waiter_entry.id,
                "exitCode": exit.unwrap_or(0),
            }
        }));
        info!(pty = %waiter_entry.id, exit = ?exit, "pty child exited");
    });

    state.emit_event(json!({
        "type": "pty.created",
        "properties": { "info": entry.info() }
    }));

    info!(pty = %id, pid, cwd = %cwd, command = %command, "pty created");
    (StatusCode::OK, Json(entry.info())).into_response()
}

pub async fn get_one(State(state): State<Arc<AdapterState>>, Path(id): Path<String>) -> Response {
    let entries = state.pty.entries.lock().await;
    match entries.get(&id) {
        Some(e) => (StatusCode::OK, Json(e.info())).into_response(),
        None => not_found("terminal not found"),
    }
}

pub async fn update(
    State(state): State<Arc<AdapterState>>,
    Path(id): Path<String>,
    Json(body): Json<ResizeBody>,
) -> Response {
    let (cols, rows) = match (&body.size, body.cols, body.rows) {
        (Some(s), _, _) => (s.cols, s.rows),
        (None, Some(c), Some(r)) => (c, r),
        _ => return internal_error("PUT /pty/:id requires {size:{cols,rows}}".into()),
    };

    let entry = {
        let entries = state.pty.entries.lock().await;
        match entries.get(&id) {
            Some(e) => e.clone(),
            None => return not_found("terminal not found"),
        }
    };

    let master = entry.master.lock().await;
    if let Err(err) = master.resize(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        return internal_error(format!("resize failed: {err}"));
    }
    drop(master);

    state.emit_event(json!({
        "type": "pty.updated",
        "properties": { "info": entry.info() }
    }));
    (StatusCode::OK, Json(entry.info())).into_response()
}

pub async fn delete(State(state): State<Arc<AdapterState>>, Path(id): Path<String>) -> Response {
    let entry = {
        let mut entries = state.pty.entries.lock().await;
        entries.remove(&id)
    };
    match entry {
        Some(entry) => {
            entry.alive.store(false, Ordering::Release);
            if let Ok(mut g) = entry.killer.lock() {
                if let Some(mut k) = g.take() {
                    let _ = k.kill();
                }
            }
            state.emit_event(json!({
                "type": "pty.deleted",
                "properties": { "id": id }
            }));
            (StatusCode::OK, Json(json!(true))).into_response()
        }
        None => not_found("terminal not found"),
    }
}

pub async fn connect_token() -> Response {
    // We're same-origin behind nginx; the WS handshake doesn't validate
    // this token. Returning a long-enough TTL stops the UI from re-asking
    // every few seconds.
    (
        StatusCode::OK,
        Json(json!({
            "token": "noop",
            "expiresAt": now_ms() + 5 * 60 * 1000,
        })),
    )
        .into_response()
}

pub async fn connect_ws(
    State(state): State<Arc<AdapterState>>,
    Path(id): Path<String>,
    Query(q): Query<ConnectQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    let entry = {
        let entries = state.pty.entries.lock().await;
        entries.get(&id).cloned()
    };
    let Some(entry) = entry else {
        return not_found("terminal not found");
    };
    let requested_cursor = q.cursor.unwrap_or(0);
    ws.on_upgrade(move |socket| run_ws_bridge(socket, entry, requested_cursor))
}

// ---------------------------------------------------------------------------
// Reader / writer threads + WS bridge
// ---------------------------------------------------------------------------

fn run_reader(mut reader: Box<dyn Read + Send>, entry: Arc<PtyEntry>) {
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let chunk = buf[..n].to_vec();
                let new_cursor = entry.cursor.fetch_add(n as u64, Ordering::AcqRel) + n as u64;
                if let Ok(mut log) = entry.log.lock() {
                    log.push(&chunk);
                }
                let _ = entry.output_tx.send(OutputChunk {
                    end_cursor: new_cursor,
                    data: Arc::new(chunk),
                });
            }
            Err(err) => {
                // EIO on the master after the child exits is expected — that
                // marks end-of-stream, not a real failure.
                let raw = err.raw_os_error();
                if raw != Some(libc_eio()) {
                    warn!(pty = %entry.id, ?err, "pty reader error");
                }
                break;
            }
        }
    }
    entry.alive.store(false, Ordering::Release);
}

#[cfg(target_os = "linux")]
fn libc_eio() -> i32 {
    5
}
#[cfg(not(target_os = "linux"))]
fn libc_eio() -> i32 {
    5
}

fn run_writer(
    mut writer: Box<dyn Write + Send>,
    mut input_rx: mpsc::UnboundedReceiver<Vec<u8>>,
    entry: Arc<PtyEntry>,
) {
    while let Some(bytes) = input_rx.blocking_recv() {
        if writer.write_all(&bytes).is_err() {
            break;
        }
        let _ = writer.flush();
    }
    info!(pty = %entry.id, "pty writer closed");
}

async fn run_ws_bridge(socket: WebSocket, entry: Arc<PtyEntry>, requested_cursor: u64) {
    let (mut ws_tx, mut ws_rx) = socket.split();

    // Subscribe BEFORE we snapshot the log so we don't drop chunks that
    // arrive in the gap between snapshot and live-stream handover.
    let mut output_rx = entry.output_tx.subscribe();

    // Replay from the requested cursor up to the current head.
    let (replay, current_cursor) = match entry.log.lock() {
        Ok(g) => g.snapshot_from(requested_cursor),
        Err(_) => return,
    };
    let mut my_cursor = current_cursor;

    if !replay.is_empty() {
        let text = String::from_utf8_lossy(&replay).to_string();
        if ws_tx.send(Message::Text(text)).await.is_err() {
            return;
        }
    }
    if send_cursor_sync(&mut ws_tx, my_cursor).await.is_err() {
        return;
    }

    loop {
        tokio::select! {
            chunk = output_rx.recv() => match chunk {
                Ok(chunk) => {
                    if chunk.end_cursor <= my_cursor {
                        // Already covered by the replay snapshot.
                        continue;
                    }
                    let start = chunk.end_cursor - chunk.data.len() as u64;
                    let from = if my_cursor > start {
                        (my_cursor - start) as usize
                    } else {
                        0
                    };
                    let slice = &chunk.data[from..];
                    let text = String::from_utf8_lossy(slice).to_string();
                    if ws_tx.send(Message::Text(text)).await.is_err() {
                        break;
                    }
                    my_cursor = chunk.end_cursor;
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    // We fell behind. Re-snapshot from where we are and
                    // resync the client cursor. Better than dropping the
                    // connection.
                    let (resync, cur) = match entry.log.lock() {
                        Ok(g) => g.snapshot_from(my_cursor),
                        Err(_) => break,
                    };
                    if !resync.is_empty() {
                        let text = String::from_utf8_lossy(&resync).to_string();
                        if ws_tx.send(Message::Text(text)).await.is_err() {
                            break;
                        }
                    }
                    my_cursor = cur;
                    if send_cursor_sync(&mut ws_tx, my_cursor).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
            msg = ws_rx.next() => match msg {
                Some(Ok(Message::Text(t))) => {
                    if entry.input_tx.send(t.into_bytes()).is_err() {
                        break;
                    }
                }
                Some(Ok(Message::Binary(b))) => {
                    if entry.input_tx.send(b).is_err() {
                        break;
                    }
                }
                Some(Ok(Message::Close(_))) | None => break,
                Some(Ok(_)) => {} // ping/pong handled by axum
                Some(Err(_)) => break,
            },
        }
    }
}

async fn send_cursor_sync<S>(ws_tx: &mut S, cursor: u64) -> Result<(), ()>
where
    S: SinkExt<Message> + Unpin,
{
    // Wire format: a single binary frame whose first byte is `0x00` and
    // whose tail is a JSON `{cursor: <n>}` blob. The client uses this to
    // align its local cursor for the next reconnect.
    let mut frame = vec![0u8];
    frame.extend_from_slice(json!({ "cursor": cursor }).to_string().as_bytes());
    ws_tx.send(Message::Binary(frame)).await.map_err(|_| ())
}
