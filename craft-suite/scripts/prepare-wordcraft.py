"""Apply the reviewed Studio adapter to the pinned WordCraft source snapshot."""
import shutil
import sys
from pathlib import Path

source = Path(sys.argv[1]).resolve()
suite = Path(__file__).resolve().parents[1]
web = source / "apps/wordcraft-web/src/web.rs"
text = web.read_text()

def replace_once(old, new):
    global text
    if text.count(old) != 1:
        raise RuntimeError(f"Upstream source changed: {old[:70]}")
    text = text.replace(old, new)

def cut(start, end):
    global text
    if text.count(start) != 1 or text.count(end) != 1 or text.index(start) > text.index(end):
        raise RuntimeError(f"Upstream source changed: {start[:70]}")
    text = text[:text.index(start)] + text[text.index(end):]

replace_once('mod font_store;', 'mod font_store;\n#[allow(dead_code)]\n#[path = "studio.rs"]\nmod studio;\n#[path = "studio_files.rs"]\nmod studio_files;')
# Studio owns document permissions and receipts; the upstream host only posts bytes.
replace_once('        let bridge = crate::host::Bridge::detect(&canvas);', '        let bridge: Option<crate::host::Bridge> = None;')
# The document center is the source for images/fonts too; local paste/drop/font access is disabled.
cut('                    let late_offers = event_clipboard.late_offers();', "                    // The browser's locale")
cut('/// Largest picture pasted from the browser', '/// `dirty` is the flag')
cut('/// Most local fonts one Load System Installed Fonts installs', '/// Closing, reloading or leaving the tab')
start = '        for f in std::mem::take(&mut raw.dropped_files) {'
end = '        embed::before_input(ctx'
if text.count(start) != 1 or text.count(end) != 1:
    raise RuntimeError("Upstream drop handling changed")
text = text[:text.index(start)] + '        raw.dropped_files.clear();\n' + text[text.index(end):]
replace_once('EventClipboard, Flavor, LateOffers, TEXT}', 'EventClipboard, Flavor, TEXT}')
replace_once('use craft::platform::open::{DroppedFile, FileIntake, IntakeSender};', 'use craft::platform::open::{FileIntake, IntakeSender};')
replace_once('services(&host, ctx.clone(), dirty, messages.clone(), intake)', 'services(&host, dirty, intake, source_token)')
replace_once('fn services(host: &Host, ctx: egui::Context, dirty: Rc<Cell<bool>>, messages: Rc<RefCell<Vec<String>>>, intake: FileIntake) -> Services {\n    let font_ctx = ctx;\n    let font_messages = messages;\n',
             'fn services(host: &Host, dirty: Rc<Cell<bool>>, intake: FileIntake, source_token: studio_files::SourceToken) -> Services {\n')
replace_once('        on_dirty: Some(Box::new(move |d| dirty.set(d))),', '''        on_dirty: Some(Box::new(move |d| {
            dirty.set(d);
            studio::dirty(d);
        })),
        studio: true,
        studio_token: Some(source_token),
        studio_bind: Some(Box::new(|id, token| studio::bind(&id.to_string(), token))),
        studio_discard: Some(Box::new(studio::discard)),''')
replace_once('''        load_system_fonts: Some(Box::new(move || {
            load_system_fonts(font_ctx.clone(), font_messages.clone());
        })),''', '        load_system_fonts: None,')
replace_once('''                    let files: Arc<dyn Files> =
                        if app_bridge.is_some() { Arc::new(crate::host::HostedFiles::new(browser.clone())) } else { browser.clone() };''',
             '''                    let source_token = studio_files::SourceToken::default();
                    let files: Arc<dyn Files> = Arc::new(studio_files::StudioFiles::new(ctx.clone(), source_token.clone()));''')
# The Studio interface is always Traditional Chinese, fonts' script coverage included.
replace_once('Lang::from_pref(&settings.lock().get().language);', 'Lang::from_pref("zh-hant");')
replace_once('                    app.autosave = false;', '                    app.autosave = false;\n                    app.ui.language = "zh-hant".into();')
# No missing-font download box: the page cannot follow its download links.
replace_once('                    app.tell_about_font_downloads();\n', '')
# List WordCraft's own and the user's fonts in the font box, again whenever they change.
replace_once('        self.app.logic(ctx);\n', '        wordcraft_ui_egui::studio_fonts::sync(&mut self.listed_fonts);\n        self.app.logic(ctx);\n')
replace_once('    author: Option<crate::prefs::HostAuthor>,\n}', '    author: Option<crate::prefs::HostAuthor>,\n    listed_fonts: Option<u64>,\n}')
replace_once('WebShell { app, sender, messages, settings, author }', 'WebShell { app, sender, messages, settings, author, listed_fonts: None }')
web.write_text(text)
shutil.copyfile(suite / "src/word-files.rs", web.parent / "studio_files.rs")
lib = source / "crates/ui-egui/src/lib.rs"
lib_text = lib.read_text()
if lib_text.count("pub mod a11y;\n") != 1:
    raise RuntimeError("Upstream UI modules changed")
lib.write_text(lib_text.replace("pub mod a11y;\n", "pub mod a11y;\npub mod studio_fonts;\n"))
shutil.copyfile(suite / "src/word-fonts.rs", source / "crates/ui-egui/src/studio_fonts.rs")
fonts = source / "crates/fonts/build.rs"
font_source = fonts.read_text()
old = 'if wasm && !small_ui_face {'
if font_source.count(old) != 1:
    raise RuntimeError("Upstream font build changed")
fonts.write_text(font_source.replace(old, 'if wasm && !small_ui_face && !(["BIZ UDPGothic", "Noto Sans CJK TC"].contains(family) && *style == "Regular") {'))
print("WordCraft Studio source adapter applied")
