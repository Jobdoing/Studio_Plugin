"""Apply the Studio integration to GridCraft v0.20.0."""
import shutil
import sys
import hashlib
from pathlib import Path

source = Path(sys.argv[1]).resolve()
suite = Path(__file__).resolve().parents[1]
font_dir = Path(sys.argv[2]).resolve()
for name, digest in {
    'fonts/NotoSansCJKtc-Regular.otf': 'dce08bd4fd91aa8aa76ed8fea4b694c2dfb8550f67871e326843212ddbeb88b4',
    'OFL.txt': '6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2',
}.items():
    if hashlib.sha256((font_dir / name).read_bytes()).hexdigest() != digest:
        raise RuntimeError(f'Unexpected pinned Noto CJK font input: {name}')

# Reject a different upstream tree before changing any file, including sliced rewrites.
expected = {
    "crates/ui-egui/src/control.rs": "6dbf786c6e0b9f73f09bd8b254d6850425cc6f0fc171ba6588fe831e3791e9e1",
    'apps/gridcraft-web/src/web.rs': 'edeccd19e81fa08ddab715f2ce5476d75d97430accdb55a2f341c2bbbe922b91',
    'crates/ui-egui/src/lib.rs': '845677abaa9233c7d56dff5ae2ee96b11f93fdefde66095fa41a7d5e624f3095',
    'crates/ui-egui/src/backstage.rs': '0a0c653135fac4b09396151d64e87babd6d1fd2c018c146b0fbc94a899caed41',
    'crates/ui-egui/src/dialogs.rs': '846c1e5724e2307adf0b465737031c801f01455879c580b8da9b7db63594b833',
    'crates/ui-egui/src/ribbon.rs': '21ee2696d09336b15b9d17756a4cb78a56b6175c8e0c6e3d16f8e56290b0cc34',
    'crates/ui-egui/src/theme.rs': 'cec33755fe5c8d162389d8d1f72a312002c0de05fa7aefd9334565678c197522',
    'apps/gridcraft-web/index.html': 'b92b0a676c6b6e98b1a61f48024e007eb9045f8298cb9c9e8c1b0116cdfaeb13',
    'crates/ui-egui/src/services.rs': 'b2853b65102c1b67c7ef41fe2ffe515e97960f5faf7b448df4b4d644500551a1',
    'crates/ui-egui/src/app.rs': 'bf19e7522f64e3cd9462247ef6699079f0aad0eef158ce1c3fa041d17e045f12',
    'crates/ui-egui/src/app/commands.rs': '043305b81421fdbba009654d93f7894a60d3c12474f295e775f8526c0b0e6434',
    'crates/ui-egui/src/app/files.rs': 'b30cf0998a9676e663f2312e351d9011ba8db3751dd7d5eeb84bdbf35b417a29',
    'crates/ui-egui/src/app/quit.rs': 'b2c8a456292cee509b46eccc68835fd78b5db73c96f166d1c9082323fb2d76f0',
    'crates/ui-egui/src/dialogs/show.rs': 'c7dbaa258c29059d36955dd44b1f0c3e2782bd23a6fc91d0b6cbbb05a94c1af9',
    'crates/ui-egui/src/backstage/options.rs': 'd62dbc7d8e6781db2e39fb4cd63e6a99d833dbd6d9823f34ccf5e24e5b32a1bb',
    'crates/ui-egui/src/ribbon/title_bar.rs': '94571289db7ac9e4993b667f3d1ccb91163ac0001b01e57ebff0c98dfb6591e7',
    'crates/ui-egui/src/theme/font_fallback.rs': 'd1e5ffd9ff2700f99261c0bd60e143c27bf49d00ddc375cccac74dcb64251df2',
}
for name, digest in expected.items():
    if hashlib.sha256((source / name).read_bytes()).hexdigest() != digest:
        raise RuntimeError(f'Expected unmodified GridCraft v0.20.0: {name}')


def patch(path, changes):
    file = source / path
    text = file.read_text()
    for old, new in changes:
        if text.count(old) != 1:
            raise RuntimeError(f"Upstream source changed: {path}: {old[:70]}")
        text = text.replace(old, new)
    file.write_text(text)


web = source / "apps/gridcraft-web/src/web.rs"
text = web.read_text()
start = text.index('        // Host modes (`craft-web-host`):')
end = text.index('        let app_bridge = bridge.clone();', start)
text = text[:start] + '        let bridge = Some(crate::host::Bridge::default());\n' + text[end:]
start = text.index("                    // Follow the browser's language")
end = text.index('                    // Preferences from an earlier visit', start)
text = text[:start] + '                    app.ui.language = gridcraft_ui_egui::i18n::Language::Zh;\n' + text[end:]
start = text.index('                    if let Some(bridge) = &app_bridge {\n                        prefs.keep_user_name')
end = text.index('                    Ok(Box::new', start)
text = text[:start] + text[end:]
start = text.index('        if let (Err(e), Some(bridge))')
end = text.index('        if let Some(el)', start)
text = text[:start] + text[end:]
start = text.index('        let dropped = ctx.input_mut')
end = text.index('        self.app.logic(ctx);', start)
text = text[:start] + '        ctx.input_mut(|i| i.raw.dropped_files.clear());\n' + text[end:]
text = text.replace('            bridge.sync(&mut self.app);', '            bridge.sync(&mut self.app, ui.ctx());')
# Studio replaces all storage services below. Keep clipboard, print and URL behavior.
start = text.index('        open_async: Some(Box::new')
end = text.index('        print: Some(Box::new', start)
text = text[:start] + text[end:]
text = text.replace('    let open_inbox = inbox.clone();\n    let picture_ctx = ctx.clone();\n', '')
text = text.replace('fn services(inbox: Inbox, ctx: egui::Context)', 'fn services(inbox: Inbox, _ctx: egui::Context)')
start = text.index('/// Trigger a browser save dialog')
text = text[:start]
# The helper now also controls embedded window chrome; keep it and its structure checks.
assert text.index('fn query_param(key: &str)') < text.index('\nstruct WebShell')
start = text.index('fn mime_for(name: &str)')
text = text[:start]
text = text.replace('WebShell { app, inbox, bridge: app_bridge, prefs }', 'WebShell { app, bridge: app_bridge, prefs }')
text = text.replace('    inbox: Inbox,\n', '')
text = text.replace('let mut prefs = crate::prefs::PrefsSync::new', 'let prefs = crate::prefs::PrefsSync::new')
web.write_text(text)
shutil.copyfile(suite / 'src/grid-web.rs', web.parent / 'host.rs')
shutil.copyfile(suite / 'src/studio.rs', web.parent / 'studio.rs')
shutil.copyfile(suite / 'src/grid-save.rs', source / 'crates/ui-egui/src/studio_save.rs')
shutil.copyfile(suite / 'src/grid-studio-tests.rs', source / 'crates/ui-egui/src/studio_tests.rs')
# Exercise the exact queue code with the actual engine without building native GPU test tools.
queue = (suite / 'src/grid-save.rs').read_text().split('impl crate::SheetApp {')[0]
(source / 'crates/engine/tests/studio_grid_save.rs').write_text(queue)

patch('crates/ui-egui/src/lib.rs', [
    ('pub mod theme;', 'pub mod theme;\npub mod studio_save;\n#[cfg(test)]\nmod studio_tests;'),
])
patch('crates/ui-egui/src/services.rs', [
    ('pub struct Services {', 'pub struct Services {\n    pub studio_saves: Option<crate::studio_save::AsyncSaves>,'),
])
patch('crates/ui-egui/src/app/commands.rs', [
    # Upstream v0.20.0 already exposes `alert` to the crate.
    ('        if let Some(r) = self.run_ui_command(id, &params) {', '''        if self.services.studio_saves.is_some() && matches!(id, "file.save" | "file.saveAs") {
            return self.save_to_studio(params.get("path").and_then(Json::as_str), params.get("studioClose").and_then(Json::as_bool).unwrap_or(false), params.get("studioCopy").and_then(Json::as_bool).unwrap_or(false));
        }
        if self.services.studio_saves.is_some() && matches!(id, "file.exportCsv" | "file.exportHtml") {
            let ext = if id == "file.exportCsv" { "csv" } else { "html" };
            let name = params.get("path").and_then(Json::as_str).unwrap_or("Copy");
            let name = std::path::Path::new(name).with_extension(ext).to_string_lossy().into_owned();
            return self.save_to_studio(Some(&name), false, true);
        }
        if self.services.studio_saves.is_some() && id == "file.open" && params.get("path").is_some() {
            self.open_dialog("open", json!({}));
            return Ok(json!({"pending": true}));
        }
        if let Some(r) = self.run_ui_command(id, &params) {'''),
    ('            "saveAs" => {\n                let suggested', '''            "saveAs" if self.services.studio_saves.is_some() => {
                if let Err(error) = self.save_to_studio(None, false, false) { self.alert(error); }
            }
            "saveAs" => {
                let suggested'''),
])
patch('crates/ui-egui/src/app.rs', [
    ('    pub fn logic(&mut self, ctx: &egui::Context) {', '''    pub fn logic(&mut self, ctx: &egui::Context) {
        if let Some(saves) = self.services.studio_saves.clone() {
            for error in saves.poll(&mut self.session) { self.alert(error); }
        }'''),
])
patch('crates/ui-egui/src/app/files.rs', [
    ('            let _ = self.session.run("file.save", json!({}));', '            let _ = self.run("file.save", json!({}));'),
    ('        let autosave_due =\n', '        // NOTE(ceiling): Studio needs destination selection; enable AutoSave when the host provides a persistent authorized target.\n        let autosave_due = self.services.studio_saves.is_none() &&\n'),
    ('        } else if self.ui.autosave && dirty_xlsx {', '        } else if self.services.studio_saves.is_none() && self.ui.autosave && dirty_xlsx {'),
])

patch('crates/ui-egui/src/dialogs/show.rs', [
    ('                        let target = if path.is_empty() {', '                        let target = if path.is_empty() && app.services.studio_saves.is_some() {\n                            Some(format!("Copy.{fmt}"))\n                        } else if path.is_empty() {'),
    ('                            app.run_or_alert(id, json!({"path": t}));', '                            app.run_or_alert(id, json!({"path": t, "studioCopy": true}));'),
])
patch('crates/ui-egui/src/app/quit.rs', [
    ('                self.run_or_alert("file.save", json!({}));\n                if self.session.active()', '                self.run_or_alert("file.save", json!({"studioClose": true}));\n                if self.services.studio_saves.is_none() && self.session.active()'),
])

patch('crates/ui-egui/src/backstage.rs', [
    ('    let label = if web {', '    let label = if web && app.services.studio_saves.is_none() {'),
    ('    let id = match fmt {\n        "pdf" =>', '''    if app.services.studio_saves.is_some() && fmt != "pdf" {
        let title = app.session.active().map(|d| d.display_title()).unwrap_or_else(|| "Book".into());
        let stem = std::path::Path::new(&title).file_stem().and_then(|s| s.to_str()).unwrap_or("Book");
        return match app.save_to_studio(Some(&format!("{stem}.{fmt}")), false, true) {
            Ok(_) => true,
            Err(error) => { app.alert(error); false }
        };
    }
    let id = match fmt {
        "pdf" =>'''),
])

patch('crates/ui-egui/src/backstage/options.rs', [
    ('    if ui.checkbox(&mut autosave, lang.tr("Save .xlsx workbooks automatically after every change")).changed() {', '''    if app.services.studio_saves.is_some() {
        ui.label("AutoSave needs a persistent destination. Use Save to choose a document-center destination.");
    }
    if ui.add_enabled(app.services.studio_saves.is_none(), egui::Checkbox::new(&mut autosave, lang.tr("Save .xlsx workbooks automatically after every change"))).changed() {'''),
])

patch('crates/ui-egui/src/ribbon/title_bar.rs', [
    ('            if resp.on_hover_text(app.ui.language.tr("AutoSave: save after every change (workbooks saved to a file)")).clicked() {', '''            let tip = if app.services.studio_saves.is_some() { "AutoSave needs a persistent destination. Use Save to choose a document-center destination." } else { "AutoSave: save after every change (workbooks saved to a file)" };
            if resp.on_hover_text(app.ui.language.tr(tip)).clicked() && app.services.studio_saves.is_none() {'''),
])

patch('crates/ui-egui/src/theme/font_fallback.rs', [
    ('pub(super) fn load_fallback(_fonts: &mut FontDefinitions, _han: HanOrder) -> Vec<String> {\n    Vec::new()\n}', '''pub(super) fn load_fallback(fonts: &mut FontDefinitions, _han: HanOrder) -> Vec<String> {
    let key = "studio-cjk".to_string();
    fonts.font_data.insert(key.clone(), std::sync::Arc::new(egui::FontData::from_static(include_bytes!("../../studio-fonts/NotoSansCJKtc-Regular.otf"))));
    vec![key]
}'''),
])
fonts = source / 'crates/ui-egui/studio-fonts'
fonts.mkdir(exist_ok=True)
shutil.copyfile(font_dir / 'fonts/NotoSansCJKtc-Regular.otf', fonts / 'NotoSansCJKtc-Regular.otf')
shutil.copyfile(font_dir / 'OFL.txt', fonts / 'OFL.txt')

# The app icon is original MIT/Apache geometry, not the restricted ArtCraft brand.
patch('apps/gridcraft-web/index.html', [
    ('<html lang="en">', '<html lang="zh-Hans">'),
])
print('GridCraft Studio adapter applied')
