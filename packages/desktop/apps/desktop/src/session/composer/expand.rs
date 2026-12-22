//! The composer's expand toggle (`ComposerEditorExpandButton`, historical `opencode#3e70763`): a
//! button beside Send switches the prompt between its compact editor, which grows to 180 pt, and a
//! tall writing area for long prompts (40% of the window, 180 pt at least). The choice is saved
//! with the global layout (`layout.composer.expanded`) and shared by the session and new-session
//! composers. It has no default shortcut (Mod+Shift+Enter sends the other way here); the command
//! palette's `prompt.expand` toggles it and can be bound in Settings > Shortcuts.

use opencode_i18n::t;
use opencode_kernel::{CommandEntry, Feature, KernelBuilder, Slot};
use rune::{El, Tx, el, icon};
use rune_theme_opencode::icons as ic;
use serde_json::json;
use session_view::palette::Pal;

use crate::App;

pub(crate) static COMPOSER_SIZE: Slot<Size> = Slot::new();

/// The prompt's size: compact, growing with its lines to 180 pt, or expanded to a fixed tall area.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Size {
    #[default]
    Compact,
    Expanded,
}

/// The app-wide keys (Desktop's `opencode.global.dat`).
const GLOBAL: &str = "opencode.global.dat";
/// Desktop's layout `composer` entry, `{ "expanded": bool }`.
const KEY: &str = "layout.composer";

/// Reads the saved choice as the window's UI restores.
pub fn restore(app: &mut App) {
    let expanded = crate::storage::text(GLOBAL, KEY)
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .is_some_and(|v| v["expanded"].as_bool() == Some(true));
    if expanded {
        *app.kernel.slots.get_mut(&COMPOSER_SIZE) = Size::Expanded;
    }
}

pub fn size(app: &App) -> Size {
    *app.kernel.slots.get(&COMPOSER_SIZE)
}

pub fn toggle(app: &mut App, tx: &mut Tx) {
    // Desktop swaps the editor's height at once.
    tx.instant();
    let next = match size(app) {
        Size::Compact => Size::Expanded,
        Size::Expanded => Size::Compact,
    };
    *app.kernel.slots.get_mut(&COMPOSER_SIZE) = next;
    if app.persists() {
        crate::storage::set_json(GLOBAL, KEY, &json!({ "expanded": next == Size::Expanded }));
    }
}

/// The prompt's fixed height while expanded (`h-[max(40vh,180px)]`).
pub fn height(app: &App) -> Option<f32> {
    (size(app) == Size::Expanded).then(|| {
        let window_h = rune::memo::layout_with("window", |r| r[3]).unwrap_or(800.0);
        (0.4 * window_h).max(session_view::composer::COMPOSER_MAX_H)
    })
}

/// The toggle beside Send; none on touch screens, as Desktop hides the composer's actions there.
/// The keyboard reaches it through the command, so Tab goes from the controls straight to Send.
pub fn button(s: &App, p: &Pal) -> Option<El> {
    if session_view::style::touch_controls() {
        return None;
    }
    let expanded = size(s) == Size::Expanded;
    let label = if expanded { t!("rune.composer.collapse") } else { t!("rune.composer.expand") };
    Some(
        el().key("composer-expand")
            .role("button")
            .label_static(label)
            .focusable(false)
            .size(28.0, 28.0)
            .radius(6.0)
            .center()
            .help(label)
            .help_above()
            .hover(p.hover)
            .press(p.pressed)
            .child(icon(if expanded { &ic::COLLAPSE } else { &ic::EXPAND }, 16.0).color(p.icon_muted))
            .on_press(|s: &mut App, tx: &mut Tx| toggle(s, tx)),
    )
}

pub struct ComposerExpandFeature;

impl Feature<App> for ComposerExpandFeature {
    fn id(&self) -> &'static str {
        "feature.composer_expand"
    }

    fn register(&self, builder: &mut KernelBuilder<App>) {
        builder.register_slot(&COMPOSER_SIZE);
        builder.add_command(
            CommandEntry::<App>::from_key(
                "prompt.expand",
                opencode_i18n::key!("rune.command.prompt.expand"),
                crate::commands::order::PROMPT_EXPAND,
                toggle,
            )
            .when(App::has_composer),
        );
    }
}
