"""Add source identity and save intent after the pinned editor preparation."""
from pathlib import Path
import sys

source = Path(sys.argv[2]).resolve()
editor = sys.argv[1]

def patch(name, old, new):
    path = source / name
    text = path.read_text()
    if text.count(old) != 1:
        raise RuntimeError(f"Unexpected {editor} source: {name}: {old[:80]}")
    path.write_text(text.replace(old, new))

ui = "crates/ui-egui/src/"
if editor == "cadcraft":
    # CAD captures save intent at the engine entrance, including non-UI callers.
    import shutil
    suite = Path(__file__).resolve().parents[1]
    patch(ui + "lib.rs", "mod closing;", "mod closing;\n#[cfg(test)]\nmod studio_save_tests;")
    shutil.copyfile(suite / "src/cad-save-tests.rs", source / ui / "studio_save_tests.rs")
    web = source / "apps/cadcraft-web/src/main.rs"
    text = web.read_text()
    assert "mod studio_format_tests" not in text
    web.write_text(text + "\n" + (suite / "src/cad-web-tests.rs").read_text())
elif editor == "wordcraft":
    commands = ui + "app/commands.rs"
    files = ui + "app/files.rs"
    # A password prompt cannot report which source it was opening once cancelled, so remember it.
    prompts = ui + "dialogs/prompts.rs"
    patch(prompts, "    let DialogResult::Ok(PasswordReply { secret, ask }) = result else {\n        return Settle::Done;", "    let DialogResult::Ok(PasswordReply { secret, ask }) = result else {\n        if let (Some(discard), Some(token)) = (&app.services.studio_discard, app.services.studio_password.take()) { discard(&token); }\n        return Settle::Done;")
    patch(commands, "            dialogs::prompts::open_password(self, &name, id, params);", "            self.services.studio_password = params.get(\"studioSource\").and_then(Value::as_str).map(str::to_string);\n            dialogs::prompts::open_password(self, &name, id, params);")
    patch(ui + "services.rs", "    pub intake: Option<craft::platform::open::FileIntake>,", "    pub intake: Option<craft::platform::open::FileIntake>,\n    /// Studio's document center owns file access.\n    pub studio: bool,\n    pub studio_token: Option<std::sync::Arc<std::sync::Mutex<Option<String>>>>,\n    pub studio_bind: Option<Box<dyn Fn(u64, &str)>>,\n    pub studio_discard: Option<Box<dyn Fn(&str)>>,\n    pub studio_password: Option<String>,")
    patch(commands, "        let document = self.session.document_id();\n        let body_epoch", "        let source = params.get(\"studioSource\").and_then(Value::as_str).map(str::to_string);\n        let document = self.session.document_id();\n        let body_epoch")
    patch(commands, "        // Another document is shown (not when Open only showed its picker):", "        if r.is_ok() && id == \"file.open\" && self.session.document_id() != document {\n            if let (Some(bind), Some(source)) = (&self.services.studio_bind, source) { bind(self.session.document_id(), &source); }\n        }\n        // Another document is shown (not when Open only showed its picker):")
    # The save names its document and whether it is a copy, which the file service cannot infer.
    patch(commands, 'let request = PickRequest::save("document").file_name(name.clone())', 'let purpose = if self.services.studio { format!("studio:{}:{}", self.session.document_id(), u8::from(!marked_saved)) } else { "document".to_string() };\n            let request = PickRequest::save(purpose).file_name(name.clone())')
    patch(files, "        if let Some(closing) = self.closing.take()\n            && let Some(id) = closing.prompt\n        {\n            self.close_prompt(closing.window, id);\n        }", "        if let Some(closing) = self.closing.take() {\n            if let (Some(discard), Some(token)) = (&self.services.studio_discard, closing.params.get(\"studioSource\").and_then(Value::as_str)) { discard(token); }\n            if let Some(id) = closing.prompt { self.close_prompt(closing.window, id); }\n        }")
    patch(ui + "app/frame.rs", '            f(self.session.dirty || panes::has_comment_drafts(self));', '            f(if self.services.studio { self.has_unsaved_documents() } else { self.session.dirty || panes::has_comment_drafts(self) });')
    patch(commands, '        let retry = matches!(id, "file.open" | "file.newFromTemplate").then(|| params.clone());', '        let retry = matches!(id, "file.open" | "file.newFromTemplate").then(|| params.clone());\n        let source = params.get("studioSource").and_then(Value::as_str).map(str::to_string);')
    patch(commands, '        r\n    }\n\n    /// [`WordApp::execute_user`] for a command', '        if r.is_err() && id == "file.open" {\n            if let (Some(discard), Some(token)) = (&self.services.studio_discard, source) { discard(&token); }\n        }\n        r\n    }\n\n    /// [`WordApp::execute_user`] for a command')
    patch(ui + "file_dialogs.rs", 'let result = picked.map(|path| self.run("file.save", json!({"path": path})));', 'let result = picked.map(|path| self.run(if self.services.studio { "file.saveAs" } else { "file.save" }, json!({"path": path})));')
    patch(ui + "file_dialogs.rs", """                        let r = self.run("file.open", json!({"path": name, "data": data}));""", """                        let mut params = json!({"path": name, "data": data});
                        if let Some(token) = self.services.studio_token.as_ref().and_then(|slot| slot.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()) {
                            params["studioSource"] = token.into();
                        }
                        let r = self.run("file.open", params);""")
    patch(ui + "tests.rs", "/// How a scripted browser save ended.", (Path(__file__).resolve().parents[1] / "src/word-save-tests.rs").read_text() + "\n/// How a scripted browser save ended.")
    web = "apps/wordcraft-web/src/web.rs"
    patch(web, '        self.app.logic(ctx);', '        self.app.logic(ctx);\n        let ids = js_sys::Array::new();\n        for document in self.app.session.documents() { ids.push(&document.id.to_string().into()); }\n        studio::forget(&ids);')

elif editor == "gridcraft":
    patch(ui + "services.rs", 'pub struct Services {', 'pub struct Services {\n    pub studio_bind: Option<Box<dyn Fn(u64, &str)>>,\n    pub studio_discard: Option<Box<dyn Fn(&str)>>,')
    patch(ui + "dialogs/show.rs", '    if app.ui_window() != home {', '    if !open && d.name == "openPassword" {\n        if let (Some(discard), Some(token)) = (&app.services.studio_discard, d.values.get("studioSource").and_then(Json::as_str)) { discard(token); }\n    }\n    if app.ui_window() != home {')
    patch(ui + "control.rs", '            return err(e);\n        }\n    }\n    ok(if deleted', '            return err(e);\n        }\n        if d.name() == "openPassword" {\n            if let (Some(discard), Some(token)) = (&app.services.studio_discard, d.values.get("studioSource").and_then(Json::as_str)) { discard(token); }\n        }\n    }\n    ok(if deleted')
    patch(ui + "app/commands.rs", "        let r = self.session.run(id, params);", "        let source = params.get(\"studioSource\").and_then(Json::as_str).map(str::to_string);\n        let previous = self.session.active().map(|doc| doc.uid);\n        let r = self.session.run(id, params);\n        if r.is_ok() && id == \"file.open\" {\n            if let (Some(source), Some(doc)) = (source, self.session.active()) {\n                if Some(doc.uid) != previous { if let Some(bind) = &self.services.studio_bind { bind(doc.uid, &source); } }\n            }\n        }")
    patch(ui + "app/commands.rs", 'return self.save_to_studio(params.get("path").and_then(Json::as_str), params.get("studioClose").and_then(Json::as_bool).unwrap_or(false), params.get("studioCopy").and_then(Json::as_bool).unwrap_or(false));', 'return self.save_to_studio_intent(params.get("path").and_then(Json::as_str), params.get("studioClose").and_then(Json::as_bool).unwrap_or(false), params.get("studioCopy").and_then(Json::as_bool).unwrap_or(false), id == "file.saveAs");')
    patch(ui + "app/commands.rs", 'if let Err(error) = self.save_to_studio(None, false, false)', 'if let Err(error) = self.save_to_studio_intent(None, false, false, true)')

elif editor == "deckcraft":
    patch(ui + "app/files.rs", '                InboxEvent::Cancelled { id } => self.pending_files.retain(|r| r.id != id),', '                InboxEvent::Cancelled { id } => {\n                    #[cfg(target_arch = "wasm32")]\n                    crate::studio_io::bind_open(id, None);\n                    self.pending_files.retain(|r| r.id != id);\n                },')
    patch(ui + "app/files.rs", '        let Some(pos) = self.pending_files.iter().position(|r| r.id == id) else { return };', '        let Some(pos) = self.pending_files.iter().position(|r| r.id == id) else {\n            #[cfg(target_arch = "wasm32")]\n            crate::studio_io::bind_open(id, None);\n            return;\n        };')
    patch(ui + "app/files.rs", '            Err(e) => {\n                self.set_status(e);\n                return;\n            }\n        };\n        let mut params', '            Err(e) => {\n                #[cfg(target_arch = "wasm32")]\n                crate::studio_io::bind_open(id, None);\n                self.set_status(e);\n                return;\n            }\n        };\n        let mut params')
    patch(ui + "app/files.rs", '        let mut params = if cmd == "slide.fromOutline" {', '        #[cfg(target_arch = "wasm32")]\n        if cmd != "file.openBytes" { crate::studio_io::bind_open(id, None); }\n        let mut params = if cmd == "slide.fromOutline" {')
    patch(ui + "app/commands.rs", '            crate::studio_io::save(self, format, false);', '            crate::studio_io::save_intent(self, format, false, id != "file.save");')
    patch(ui + "app/files.rs", 'pub fn save_as_dialog(&mut self, format: &str) { crate::studio_io::save(self, format, false); }', 'pub fn save_as_dialog(&mut self, format: &str) { crate::studio_io::save_intent(self, format, false, true); }')
    patch(ui + "app/files.rs", "        match result {\n            Err(e) if cmd == \"file.openBytes\"", "        #[cfg(target_arch = \"wasm32\")]\n        if cmd == \"file.openBytes\" {\n            if result.is_ok() { if let Some(doc) = self.session.active_mut() { doc.path = Some(name.into()); } }\n            crate::studio_io::bind_open(id, result.is_ok().then(|| self.session.active().map(|doc| doc.uid)).flatten());\n        }\n        match result {\n            Err(e) if cmd == \"file.openBytes\"")

elif editor == "pdfcraft":
    patch(ui + "editing/save.rs", '            let _ = (path, target);', '            let _ = path;')
    patch(ui + "editing/save.rs", 'crate::studio_io::start_save(self, index, id, &name, bytes, Box::new(after))', 'crate::studio_io::start_save(self, index, id, &name, bytes, matches!(target, SaveTarget::As), Box::new(after))')
    patch(ui + "app/files.rs", 'match crate::studio::open_many("pdf-document").await {', 'match crate::studio::open_documents("pdf-document").await {')
    patch(ui + "app/files.rs", 'inbox.lock().unwrap_or_else(std::sync::PoisonError::into_inner).extend(files);', 'opened.lock().unwrap_or_else(std::sync::PoisonError::into_inner).extend(files);')
    patch(ui + "app/files.rs", '            let inbox = self.inbox.clone();\n            let failed', '            let opened = self.studio_opened.clone();\n            let failed')
    patch(ui + "lib.rs", '    pub inbox: Inbox,', '    pub inbox: Inbox,\n    pub(crate) studio_opened: std::sync::Arc<std::sync::Mutex<Vec<(String, Vec<u8>, String)>>>,')
    patch(ui + "app.rs", '            inbox: Default::default(),', '            inbox: Default::default(),\n            studio_opened: Default::default(),')
    patch(ui + "app.rs", '        let arrived: Vec<(String, Vec<u8>)> = self.inbox.lock()', '        #[cfg(target_arch = "wasm32")]\n        {\n            let opened = std::mem::take(&mut *self.studio_opened.lock().unwrap_or_else(std::sync::PoisonError::into_inner));\n            for (name, bytes, token) in opened {\n                if let Err(error) = self.open_bytes(&name, Some(format!("studio-source:{token}")), bytes) { self.notify_error(error); }\n            }\n        }\n        let arrived: Vec<(String, Vec<u8>)> = self.inbox.lock()')
    patch(ui + "app/files.rs", '        let Some(mut p) = self.password_prompt.take() else { return };\n        zeroize::Zeroize::zeroize(&mut p.input);\n        let Some(pw) = password.map(zeroize::Zeroizing::new) else {', '        let Some(mut p) = self.password_prompt.take() else { return };\n        zeroize::Zeroize::zeroize(&mut p.input);\n        let Some(pw) = password.map(zeroize::Zeroizing::new) else {\n            #[cfg(target_arch = "wasm32")]\n            if let Some(token) = p.path.as_deref().and_then(|value| value.strip_prefix("studio-source:")) { crate::studio::discard(token); }')
    patch(ui + "app/files.rs", '        if let Some(r) = self.open_converted(name, &bytes) {', '        if let Some(r) = self.open_converted(name, &bytes) {\n            #[cfg(target_arch = "wasm32")]\n            if let Some(token) = path.as_deref().and_then(|value| value.strip_prefix("studio-source:")) { crate::studio::discard(token); }')
    patch(ui + "app/files.rs", '            Err(e) => return Err(e.to_string()),\n        };\n        self.finish_open(name, path, bytes.len(), prepared, activate)', '            Err(e) => {\n                #[cfg(target_arch = "wasm32")]\n                if let Some(token) = path.as_deref().and_then(|value| value.strip_prefix("studio-source:")) { crate::studio::discard(token); }\n                return Err(e.to_string());\n            },\n        };\n        self.finish_open(name, path, bytes.len(), prepared, activate)')
    patch(ui + "app/files.rs", '        let id = self.session.commit_open(prepared);', '        let id = self.session.commit_open(prepared);\n        #[cfg(target_arch = "wasm32")]\n        if let Some(token) = path.as_deref().and_then(|value| value.strip_prefix("studio-source:")) { crate::studio::bind(&id.0.to_string(), token); }')
else:
    raise ValueError(editor)
import shutil
suite = Path(__file__).resolve().parents[1]
files = {
    "cadcraft": [("studio.rs", "apps/cadcraft-web/src/studio.rs")],
    "wordcraft": [("studio.rs", "apps/wordcraft-web/src/studio.rs")],
    "gridcraft": [("studio.rs", "apps/gridcraft-web/src/studio.rs"), ("grid-web.rs", "apps/gridcraft-web/src/host.rs"), ("grid-save.rs", ui + "studio_save.rs")],
    "deckcraft": [("studio.rs", ui + "studio.rs"), ("studio.rs", "apps/deckcraft-web/src/web/studio.rs"), ("deck-save.rs", ui + "studio_io.rs")],
    "pdfcraft": [("studio.rs", ui + "studio.rs"), ("pdf-save.rs", ui + "studio_io.rs")],
}
for original, destination in files[editor]:
    shutil.copyfile(suite / "src" / original, source / destination)
if editor == "gridcraft":
    (source / "crates/engine/tests/studio_grid_save.rs").write_text((suite / "src/grid-save.rs").read_text().split("impl crate::SheetApp {")[0])
if editor == "deckcraft":
    path = source / "apps/deckcraft-web/src/web.rs"
    text = path.read_text()
    path.write_text(text[:text.index("fn services(inbox:")] + (suite / "src/deck-web.rs").read_text())
print(f"Prepared {editor} file identity and save intent")
