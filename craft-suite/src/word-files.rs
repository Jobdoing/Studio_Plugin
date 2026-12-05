//! Studio file access: every pick and save goes through the document center bridge.
//! The browser's own pickers and downloads are never used.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use craft::host::{FileError, Files, PendingPick, PickId, PickKind, PickRequest, Picked, WriteIntent};

use super::studio;

/// The source token of the document picked last, until `file.open` takes it.
pub type SourceToken = Arc<Mutex<Option<String>>>;

#[derive(Default)]
struct Answers {
    last: u64,
    ready: HashMap<u64, (Picked, Option<String>)>,
}

fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct StudioFiles {
    answers: Arc<Mutex<Answers>>,
    token: SourceToken,
    ctx: egui::Context,
}

impl StudioFiles {
    pub fn new(ctx: egui::Context, token: SourceToken) -> Self {
        Self { answers: Default::default(), token, ctx }
    }

    fn issue(&self) -> PickId {
        let mut answers = lock(&self.answers);
        answers.last += 1;
        PickId(answers.last)
    }
}

fn failed(error: String) -> Picked {
    if error == "CANCELLED" { Picked::Cancelled } else { Picked::Failed(error) }
}

impl Files for StudioFiles {
    fn pick(&self, request: PickRequest) -> PickId {
        let id = self.issue();
        let answers = self.answers.clone();
        let ctx = self.ctx.clone();
        let finish = move |picked: Picked, token: Option<String>| {
            lock(&answers).ready.insert(id.0, (picked, token));
            ctx.request_repaint();
        };
        match request.kind {
            // The destination is chosen once, by Studio, when the bytes are saved.
            PickKind::Save => match request.file_name {
                Some(name) => finish(Picked::Saved { path: name.into(), file_type: None }, None),
                None => finish(Picked::Cancelled, None),
            },
            PickKind::Open => wasm_bindgen_futures::spawn_local(async move {
                if request.purpose == "document" {
                    match studio::open_document(&request.purpose).await {
                        Ok(Some((name, bytes, token))) => finish(Picked::Contents(vec![(name, bytes)]), Some(token)),
                        Ok(None) => finish(Picked::Cancelled, None),
                        Err(error) => finish(failed(error), None),
                    }
                } else {
                    match studio::open(&request.purpose).await {
                        Ok(Some(file)) => finish(Picked::Contents(vec![file]), None),
                        Ok(None) => finish(Picked::Cancelled, None),
                        Err(error) => finish(failed(error), None),
                    }
                }
            }),
            PickKind::OpenMany => wasm_bindgen_futures::spawn_local(async move {
                match studio::open_many(&request.purpose).await {
                    Ok(files) if files.is_empty() => finish(Picked::Cancelled, None),
                    Ok(files) => finish(Picked::Contents(files), None),
                    Err(error) => finish(failed(error), None),
                }
            }),
            _ => finish(Picked::Cancelled, None),
        }
        id
    }

    fn take_answer(&self, id: PickId) -> Option<Picked> {
        let (picked, token) = lock(&self.answers).ready.remove(&id.0)?;
        if let Some(token) = token {
            // A document picked for something other than opening it never took its token.
            if let Some(unused) = lock(&self.token).replace(token) {
                studio::discard(&unused);
            }
        }
        Some(picked)
    }

    fn forget(&self, id: PickId) {
        if let Some((_, Some(token))) = lock(&self.answers).ready.remove(&id.0) {
            studio::discard(&token);
        }
    }

    fn pending_pick(&self) -> Option<PendingPick> {
        None
    }

    fn read(&self, path: &Path) -> Result<Vec<u8>, FileError> {
        Err(FileError::NotFound(path.to_path_buf()))
    }

    fn write(&self, path: &Path, _bytes: &[u8], _intent: WriteIntent) -> Result<bool, FileError> {
        Err(FileError::NotFound(path.to_path_buf()))
    }

    fn last_folder(&self, _purpose: &str) -> Option<PathBuf> {
        None
    }

    /// The UI names the document and the intent as `studio:<document id>:<copy>`
    /// (`file.save`, `file.saveAs` and exports); anything else is saved as an unbound copy.
    fn save(&self, request: PickRequest, bytes: Vec<u8>) -> PickId {
        let id = self.issue();
        let (document, copy) = request
            .purpose
            .strip_prefix("studio:")
            .and_then(|rest| rest.split_once(':'))
            .map_or((String::new(), true), |(document, copy)| (document.to_string(), copy == "1"));
        let name = request.file_name.unwrap_or_else(|| "Document.docx".into());
        let save_as = request.save_as || document.is_empty();
        let answers = self.answers.clone();
        let ctx = self.ctx.clone();
        wasm_bindgen_futures::spawn_local(async move {
            let picked = match studio::save_document(&document, &name, &bytes, save_as, copy).await {
                Ok(filename) => Picked::Saved { path: filename.into(), file_type: None },
                Err(error) => failed(error),
            };
            lock(&answers).ready.insert(id.0, (picked, None));
            ctx.request_repaint();
        });
        id
    }

    fn can_pick(&self) -> bool {
        true
    }

    fn browser_saves(&self) -> bool {
        true
    }
}
