fn studio_app() -> (WordApp, WebSaves) {
    let (mut app, saves) = web_picker_app();
    app.services.studio = true;
    (app, saves)
}

fn studio_receipt(saves: &WebSaves, name: &str) {
    assert!(saves.0.answer_to(saves.last(), Picked::Saved { path: name.into(), file_type: None }), "a save was open");
}

fn studio_reported_dirty(app: &mut WordApp) -> std::rc::Rc<std::cell::Cell<bool>> {
    let dirty = std::rc::Rc::new(std::cell::Cell::new(false));
    let observed = dirty.clone();
    app.services.on_dirty = Some(Box::new(move |value| observed.set(value)));
    dirty
}

fn studio_frame(app: &mut WordApp) {
    egui::Context::default().run_ui(egui::RawInput::default(), |ui| app.logic(ui.ctx())).drop_without_applying_deltas();
}

#[test]
fn studio_save_names_its_document_and_intent() {
    for (command, path, copy, save_as) in [("file.save", "a.docx", 0, true), ("file.saveAs", "a.txt", 1, false)] {
        let (mut app, saves) = studio_app();
        let id = app.session.document_id();
        app.execute(command, json!({"path": path})).unwrap();
        let request = saves.0.requests().pop().expect("a save was handed to the file service");
        assert_eq!(request.purpose, format!("studio:{id}:{copy}"));
        assert_eq!(request.save_as, save_as);
    }
}

#[test]
fn studio_receipt_names_the_document_and_releases_the_guard() {
    let (mut app, saves) = studio_app();
    let dirty = studio_reported_dirty(&mut app);
    app.execute("file.save", json!({})).unwrap();
    studio_frame(&mut app);
    assert!(dirty.get(), "starting delivery is not a save receipt");
    studio_receipt(&saves, "Acknowledged.docx");
    studio_frame(&mut app);
    assert_eq!(app.session.path.as_deref(), Some(std::path::Path::new("Acknowledged.docx")));
    assert!(!dirty.get());
}

#[test]
fn studio_failed_or_cancelled_save_keeps_the_document_unsaved() {
    for outcome in [Picked::Cancelled, Picked::Failed("Upload rejected".into())] {
        let (mut app, saves) = studio_app();
        let dirty = studio_reported_dirty(&mut app);
        app.execute("file.save", json!({})).unwrap();
        assert!(saves.0.answer_to(saves.last(), outcome));
        studio_frame(&mut app);
        assert!(app.session.path.is_none());
        assert!(app.session.dirty && dirty.get());
    }
}

#[test]
fn studio_receipt_keeps_edits_made_after_serialization_unsaved() {
    let (mut app, saves) = studio_app();
    app.execute("file.save", json!({})).unwrap();
    app.execute("text.insert", json!({"text": "Later edits"})).unwrap();
    studio_receipt(&saves, "Earlier.docx");
    app.settle_saves();
    assert!(app.session.dirty && body_text(&app).contains("Later edits"));
}

#[test]
fn studio_export_does_not_rename_or_clean_the_source() {
    let (mut app, saves) = studio_app();
    app.execute("file.saveAs", json!({"path": "copy.txt"})).unwrap();
    studio_receipt(&saves, "Export.txt");
    app.settle_saves();
    assert!(app.session.path.is_none() && app.session.dirty);
}

#[test]
fn studio_receipt_belongs_to_the_document_that_was_saved() {
    let (mut app, saves) = studio_app();
    let original = app.session.document_id();
    app.execute("file.save", json!({})).unwrap();
    app.execute("file.new", json!({})).unwrap();
    app.execute("text.insert", json!({"text": "Replacement document"})).unwrap();
    app.session.path = Some("Replacement.docx".into());
    assert_ne!(app.session.document_id(), original);
    studio_receipt(&saves, "Old-document.docx");
    app.settle_saves();
    assert_eq!(app.session.path.as_deref(), Some(std::path::Path::new("Replacement.docx")));
    assert!(app.session.dirty && body_text(&app).contains("Replacement document"));
}

#[test]
fn studio_dirty_report_includes_background_documents() {
    let (mut app, _saves) = studio_app();
    let original = app.session.document_id();
    app.run("file.new", json!({})).unwrap();
    assert!(!app.session.dirty);
    let dirty = studio_reported_dirty(&mut app);
    studio_frame(&mut app);
    assert!(dirty.get(), "leaving Studio must still protect the background document");
    app.run("view.switchWindows", json!({"id": original})).unwrap();
    app.run("file.close", json!({})).unwrap();
    app.run("ui.saveChanges", json!({"answer": "dontSave"})).unwrap();
    studio_frame(&mut app);
    assert!(!dirty.get(), "discarding the only unsaved document releases the guard");
}

#[test]
fn studio_open_binds_a_good_source_and_discards_a_failed_one() {
    for (bytes, name, good) in [(&b"Opened text"[..], "Opened.txt", true), (&b"Not a document"[..], "Broken.docx", false)] {
        let (mut app, _saves) = studio_app();
        let events = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let (bound, discarded) = (events.clone(), events.clone());
        app.services.studio_bind = Some(Box::new(move |_, token| bound.borrow_mut().push(format!("bind {token}"))));
        app.services.studio_discard = Some(Box::new(move |token| discarded.borrow_mut().push(format!("discard {token}"))));
        app.run("file.new", json!({})).unwrap();
        let opened = app.run("file.open", json!({"path": name, "data": wordcraft_engine::cmd::insert::base64_encode(bytes), "studioSource": "source"}));
        assert_eq!(opened.is_ok(), good);
        assert_eq!(*events.borrow(), vec![format!("{} source", if good { "bind" } else { "discard" })]);
    }
}

#[test]
fn studio_abandoned_open_prompt_releases_its_source() {
    let (mut app, _saves) = studio_app();
    let discarded = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let observed = discarded.clone();
    app.services.studio_discard = Some(Box::new(move |token| observed.borrow_mut().push(token.to_string())));
    // Closing a dirty document asks first; cancelling that question abandons the command.
    app.run("file.close", json!({"studioSource": "pending-source"})).unwrap();
    app.run("ui.saveChanges", json!({"answer": "cancel"})).unwrap();
    assert_eq!(*discarded.borrow(), vec!["pending-source"]);
    assert!(app.session.dirty && body_text(&app).contains(UNSAVED));
}
