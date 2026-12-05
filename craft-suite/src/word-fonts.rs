//! The web build's font list. The framework's catalog scans on a thread, which a page cannot
//! start, and it never sees the fonts compiled into WordCraft or added by the user.

use std::collections::HashSet;

use craft::font_manager::{Catalog, Source};
use wordcraft_fonts::FontDb;

/// Keep the process's catalog in step with WordCraft's fonts; `listed` remembers the last state.
pub fn sync(listed: &mut Option<u64>) {
    let fonts = FontDb::global();
    let generation = fonts.generation();
    if *listed != Some(generation) {
        register(Catalog::global(), fonts, fonts.families());
        *listed = Some(generation);
    }
}

/// Make `catalog` ready and list `families` as `fonts` draws them.
fn register(catalog: &Catalog, fonts: &FontDb, families: Vec<String>) {
    catalog.rescan();
    catalog.remove_added(Source::App);
    let mut seen = HashSet::new();
    // NOTE(ceiling): one face per family name, and the catalog keeps its own copy of the bytes; list
    // from borrowed bytes once the framework can take them.
    for family in families {
        let face = fonts.face(&family, "Regular");
        if seen.insert(face.data().as_ptr()) {
            if let Err(error) = catalog.add_bytes(face.data().to_vec(), Source::App, &Default::default()) {
                log::warn!("font {family} is not listed: {error}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn studio_font_list_holds_the_bundled_families_once() {
        // Bundled families only: a native test also sees this computer's fonts, a page does not.
        let bundled = ["Inter", "JetBrains Mono", "Source Sans 3", "Source Serif 4"];
        let families = || bundled.map(String::from).to_vec();
        let catalog = Catalog::of_files(Vec::new());
        register(&catalog, FontDb::global(), families());
        assert!(catalog.is_ready());
        let listed = catalog.families();
        for family in bundled {
            assert!(listed.iter().any(|name| name == family), "{family} is not listed: {listed:?}");
        }
        let faces = catalog.faces().len();
        register(&catalog, FontDb::global(), families());
        assert_eq!(catalog.faces().len(), faces, "registering again must replace, not add");
    }
}
