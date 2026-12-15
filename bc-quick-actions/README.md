# Quick Actions

*Part of [Nightstand](../README.md).*

A panel in Bondage Club chat rooms for doing activities (kiss, caress, wiggle, struggle, ...)
without opening the character dialog and hunting through body zones every time.

- **Target**: pick yourself or anyone in the room. It stays on them until you pick someone else in this
  menu: opening someone's dialog, people coming and going, or the room refreshing don't change it. If they step
  out, the menu shows them as "not here" and actions wait (nothing goes to you or anyone else instead) until
  they're back or you pick again.
- **Favorites**: pinned actions, one click each. `Alt+1`..`Alt+9` fire the first nine in order;
  drag a favorite onto another to reorder them (and so re-assign the hotkeys). Up to 30
  favorites each for "on myself" and "on others".
- **Messages**: **+ Write a message** to send your own text: **Say** (normal chat), **Emote** (`*`;
  start with `*` for an action without your name) or **Whisper** to the current target (not possible
  while the target is "Me"). Enter or **Send** sends it now; **☆ Save** keeps it as a one-click message
  (✎ edits its text or kind, or deletes it). Up to 30 saved messages. Messages go through the game's own
  chat functions, so gag speech, owner rules, forbidden words and whisper range apply as if you'd typed
  them; chat commands (`/...`) aren't run. The cooldown applies here too.
- **Sequences**: a few steps played in order with one click, such as kiss → caress → whisper.
  **● Record** (on yourself or on others, whichever the target is), do the actions here or through the
  game's dialog, or drag Favorites, Recent and saved Messages into the box (onto a step to put it in
  front of that step), name it and **Save**. **+ Add a message step** adds a saved message too.
  **▶** plays it on your current target, 3 s between steps (✎ changes the gap to 1–12 s, renames it,
  adds, removes or reorders steps, or deletes it). Drag a step, or use ▲ ▼, to move it. Click it
  again to stop. A step that isn't possible right now (gagged, arms tied, ...) is skipped, with no
  gap for it, and a note afterwards says which; hovering the sequence shows which steps would be
  skipped, and it's only greyed out when none is possible. It stops on its own if you or the target
  leave the room, and always plays on the person it started on (whisper steps go to them; they can't be in a sequence on yourself). Up
  to 12 steps, 15 sequences each for "on myself" and "on others".
- **Recent**: the last activities you did, including ones done through the normal dialog. Click
  to repeat, ☆ to pin.
- **+ Find an action**: pick a body zone and see every activity possible on the target right now.

Buttons are greyed out when an action isn't possible at the moment (gagged, arms tied, the target
doesn't allow interaction, ...), with the reason on hover. Actions go through the game's own
`ActivityRun`, the same call the dialog makes, so messages, arousal and add-on reactions all
behave exactly as if you'd clicked through the dialog.

## The bar

- It's the **⚡** tab on the shared dock's rail ([BC Dock](../bc-dock/README.md)), with Friend
  Manager and Vibe Link. Click the tab to slide the panel out or back; the dock handles position,
  side, width and opacity.
- The header shows who you're targeting. **A− / A+** scale the text and buttons (70–160%).
- It only shows in chat rooms. It needs `bc-dock.js` (the loader requires it), not the other add-ons.

Favorites, saved messages, sequences, recents and text size are saved in your account's
`ExtensionSettings.QuickActions`, so they follow you across browsers.

## Rules

Bondage Club's add-on rules ask scripts not to affect other players without their consent and not
to be usable for spam:

- **Only what the game's own dialog allows.** Each action runs the game's own activity call with the
  game's own permission checks, so it can't do anything to someone that you couldn't do by hand.
- **No spam.** The same action on the same person can't be repeated faster than the cooldown
  (1.5 s by default; ⚙ in the panel header), and holding Alt+number doesn't auto-repeat. A sequence's
  steps are at least 1 s apart and also wait out that cooldown; one click plays it once, never on a loop.
- **Only what you'd type.** Messages use the game's own chat functions with its own checks, and the
  same message can't be repeated faster than the cooldown.
- **Only when you act.** Nothing runs by itself. A future auto-react would only answer things done
  to you, at most once per cooldown.

## Planned

- **Auto-react**: respond automatically when someone uses a chosen activity or item on you, with
  per-trigger cooldowns and loop protection against other auto-responders.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) in Chrome or Edge.
2. Install **[Nightstand](https://github.com/BountyHunter9000/nightstand/raw/main/nightstand.user.js)**, the one script for all the add-ons, and
   confirm in Tampermonkey.
3. Reload the game. Quick Actions runs at its latest release; the dock's ⚙ → **Add-ons** turns it off or picks an
   earlier version (see [One script for all add-ons](../bc-dock/README.md#one-script-for-all-add-ons)).

New releases arrive by themselves while the menu is on Latest. To work on the code itself, see
[Development](../README.md#development).
