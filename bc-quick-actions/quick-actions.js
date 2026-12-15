// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BountyHunter9000. Part of Nightstand: https://github.com/BountyHunter9000/nightstand
// Quick Actions for Bondage Club
// A small floating bar in chat rooms: pick a target, then fire favourite or recent activities
// with one click (or Alt+1..9) instead of going through the character dialog each time.
// Also sends your own chat messages (say, emote, whisper to the target), saved as presets and usable in sequences.
"use strict";

(async () => {

	// ModSDK: the full name groups the add-ons as "Nightstand: …" in mod lists, with a link to the add-on's folder
	const MOD_INFO = { name: "NS_QuickActions", fullName: "Nightstand: Quick Actions", version: "0.7.1", repository: "https://github.com/BountyHunter9000/nightstand/tree/main/bc-quick-actions" };
	const TAG = "[QuickActions]";
	const SETTINGS_KEY = "QuickActions";
	const MAX_RECENT = 10;
	const MAX_FAVS_PER_SIDE = 30; // separately for "on myself" and "on others"
	const MAX_SEQS_PER_SIDE = 15;
	const MAX_SEQ_STEPS = 12;
	const GAP_CHOICES = [1, 2, 3, 5, 8, 12]; // seconds between a sequence's steps
	const MAX_MSGS = 30; // saved message presets
	const MAX_MSG_LEN = 1000; // the game's ServerChatMessageMaxLength
	/** @type {Record<QAMsgMode, string>} */
	const MODE_ICON = { chat: "💬", emote: "✱", whisper: "🤫" };
	/** @type {Record<QAMsgMode, string>} */
	const MODE_NAME = { chat: "Say", emote: "Emote", whisper: "Whisper" };

	// Re-running the script (dev reload) replaces the previous instance
	if (window.QuickActions && typeof window.QuickActions.unload === "function") window.QuickActions.unload();

	/** @param {number} ms */
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	while (typeof bcModSdk === "undefined" || typeof ServerSocket === "undefined" || typeof Player === "undefined" || typeof ActivityRun === "undefined")
		await sleep(250);

	const mod = bcModSdk.registerMod(MOD_INFO);

	// ---------- settings (saved to the account through ExtensionSettings, so they follow you across devices) ----------

	// An action is { activity, group, item?, self } — item is the asset name for item activities (e.g. MoanGag with a gag)
	// (older versions also saved pos/size/collapsed/dock here; the shared dock handles those now)
	// cooldownSec: the least time between two runs of the same action on the same person (anti-spam, set in the panel's ⚙)
	/**
	 * @typedef {{ activity: ActivityName, group: AssetGroupItemName, self?: boolean, item?: string }} QAAction
	 * @typedef {"chat" | "emote" | "whisper"} QAMsgMode
	 * @typedef {{ text: string, mode: QAMsgMode }} QAMessage a chat message you wrote; whispers go to the current target
	 * @typedef {QAAction | QAMessage} QAStep
	 * @typedef {{ name: string, self: boolean, steps: QAStep[], gapSec: number }} QASequence
	 * @typedef {{ favorites: QAAction[], recent: QAAction[], cooldownSec: number, scale?: number, sequences?: QASequence[], messages?: QAMessage[] }} QASettings
	 */
	/** @returns {QASettings} */
	const DEFAULTS = () => ({ favorites: [], recent: [], cooldownSec: 1.5 });
	let settings = DEFAULTS();
	const COOLDOWN_CHOICES = [0.5, 1, 1.5, 2, 3, 5, 10];

	// Always starts from the defaults: settings belong to one account, and logging in as another in the same tab
	// mustn't carry the previous account's favorites over (and save them into this one)
	function loadSettings() {
		clearTimeout(saveTimer); // a save still pending for the previous account
		settings = DEFAULTS();
		try {
			const raw = Player.ExtensionSettings?.[SETTINGS_KEY];
			if (typeof raw === "string" && raw) settings = { ...settings, .../** @type {Partial<QASettings>} */ (JSON.parse(LZString.decompressFromUTF16(raw) || "{}")) };
		} catch (e) {
			console.warn(TAG, "settings load failed", e);
		}
	}

	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let saveTimer;
	function saveSettings() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(() => {
			if (!Player.ExtensionSettings) return;
			Player.ExtensionSettings[SETTINGS_KEY] = LZString.compressToUTF16(JSON.stringify(settings));
			ServerPlayerExtensionSettingsSync(SETTINGS_KEY);
		}, 1000);
	}

	/**
	 * @param {QAAction} a
	 * @param {QAAction} b
	 */
	const sameAction = (a, b) => a.activity === b.activity && a.group === b.group && (a.item || "") === (b.item || "") && !!a.self === !!b.self;

	/**
	 * Message steps and presets have text; activity steps don't
	 * @param {QAStep} s
	 * @returns {s is QAMessage}
	 */
	const isMsg = (s) => typeof (/** @type {any} */ (s).text) === "string";

	// ---------- game helpers ----------

	/** @param {string} name */
	function activityLabel(name) {
		let txt = "";
		try {
			txt = ActivityDictionaryText(`Activity${name}`);
		} catch {
			// not available in this game or browser: the fallback is used
		}
		if (txt && !txt.startsWith("MISSING")) return txt;
		// Add-on activities (LSCG_Nuzzle, ...) often lack dictionary text; make the internal name readable
		return name.replace(/^[A-Za-z]+_/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
	}

	/**
	 * @param {Character | null} target
	 * @param {AssetGroupItemName} group
	 */
	function groupLabel(target, group) {
		try {
			const g = AssetGroupGet(target?.AssetFamily || "Female3DCG", group);
			if (g?.Description) return g.Description;
		} catch {
			// not available in this game or browser: the fallback is used
		}
		return group.replace(/^Item/, "");
	}

	/**
	 * @param {QAAction} a
	 * @param {Character | null} target
	 */
	function actionLabel(a, target) {
		return `${activityLabel(a.activity)} · ${groupLabel(target, a.group)}`;
	}

	/**
	 * @param {QAStep} s
	 * @param {Character | null} target
	 */
	const stepLabel = (s, target) => (isMsg(s) ? `${MODE_ICON[s.mode] || ""} ${s.text}` : actionLabel(s, target));

	function roomCharacters() {
		return CurrentScreen === "ChatRoom" && Array.isArray(ChatRoomCharacter) ? ChatRoomCharacter : [];
	}

	// Mirrors what the character dialog offers right now: permission, distance, restraints, gags...
	/**
	 * @param {Character | null} target
	 * @param {QAAction} action
	 * @returns {{ error: string } | { error?: undefined, group: AssetItemGroup, itemActivity: ItemActivity }}
	 */
	function findAllowed(target, action) {
		if (!target) return { error: "Your target isn't in this room right now." };
		if (!target.IsPlayer() && !ServerChatRoomGetAllowItem(Player, target)) return { error: `${target.Name} doesn't allow you to interact.` };
		const group = AssetGroupGet(target.AssetFamily, action.group);
		if (!group) return { error: "Unknown body zone." };
		const options = ActivityAllowedForGroup(target, action.group);
		const match = options.find(
			(o) => o.Activity?.Name === action.activity && !o.Blocked && (!action.item || o.Item?.Asset?.Name === action.item)
		);
		return match ? { group, itemActivity: match } : { error: `${activityLabel(action.activity)} isn't possible on ${target.Name} right now.` };
	}

	// When each action last ran on each person, so a favorite can't be fired faster than the cooldown
	/** @type {Map<string, number>} */
	const lastRun = new Map();
	/**
	 * Runs an action or sends a message, unless the cooldown or the game says no (shown as a toast)
	 * @param {QAStep} step
	 * @param {Character | null} target
	 * @returns {boolean} whether it went out
	 */
	function runAction(step, target) {
		const wait = cooldownLeft(step, target);
		if (wait > 0) return (ui.toast(`Wait ${Math.ceil(wait / 100) / 10} s before doing that again.`), false);
		const err = runStep(step, target);
		if (err) ui.toast(err);
		return !err;
	}

	// The same message counts as a repeat wherever it goes in the room; a whisper only to the same person
	/**
	 * @param {QAStep} s
	 * @param {Character | null} target
	 */
	const stepKey = (s, target) =>
		isMsg(s) ? `msg|${s.mode}|${s.mode === "whisper" ? target?.MemberNumber : ""}|${s.text.trim()}` : `${target?.MemberNumber}|${s.activity}|${s.group}|${s.item || ""}`;

	/**
	 * How long (ms) until this action may run on this person (or this message be sent) again
	 * @param {QAStep} step
	 * @param {Character | null} target
	 */
	function cooldownLeft(step, target) {
		return Math.max(0.5, Number(settings.cooldownSec) || 1.5) * 1000 - (Date.now() - (lastRun.get(stepKey(step, target)) || 0));
	}

	/**
	 * @param {QAStep} step
	 * @param {Character | null} target
	 * @returns {string | undefined} why it didn't run
	 */
	const runStep = (step, target) => (isMsg(step) ? sendNow(step, target) : runNow(step, target));

	/**
	 * findAllowed for actions, messageError for messages
	 * @param {Character | null} target
	 * @param {QAStep} s
	 * @returns {{ error?: string }}
	 */
	function checkStep(target, s) {
		if (!isMsg(s)) return findAllowed(target, s);
		const error = messageError(s, target);
		return error === undefined ? {} : { error };
	}

	/**
	 * Why this message can't be sent right now (undefined: it can)
	 * @param {QAMessage} m
	 * @param {Character | null} target
	 * @returns {string | undefined}
	 */
	function messageError(m, target) {
		if (CurrentScreen !== "ChatRoom") return "You're not in a chat room.";
		if (typeof ChatRoomSendChatMessage !== "function" || typeof ChatRoomSendEmote !== "function" || typeof ChatRoomSendWhisper !== "function")
			return "This game version can't send messages from here.";
		if (!m.text.trim()) return "The message is empty.";
		if (m.mode === "whisper") {
			if (!target) return "Your target isn't in this room right now.";
			if (target.IsPlayer()) return "Pick someone in the Target menu to whisper to.";
		}
	}

	/**
	 * Sends through the game's own chat functions, the ones the chat box uses, so gag speech, owner rules,
	 * forbidden words and whisper range apply as if you had typed it. Chat commands (/...) aren't run.
	 * @param {QAMessage} m
	 * @param {Character | null} target
	 * @returns {string | undefined} why it wasn't sent
	 */
	function sendNow(m, target) {
		const err = messageError(m, target);
		if (err) return err;
		const text = m.text.trim().slice(0, MAX_MSG_LEN);
		if (m.mode === "whisper") {
			const who = /** @type {Character} */ (target);
			const res = ChatRoomSendWhisper(/** @type {number} */ (who.MemberNumber), text);
			if (res === "target-out-of-range") return `${who.Name} is out of whisper range.`;
			if (res !== true) return "Your target isn't in this room right now.";
		} else if (m.mode === "emote") {
			// The game drops one leading *; a second one makes it an action (no name in front)
			ChatRoomSendEmote(text.startsWith("*") ? text : `*${text}`);
		} else if (!ChatRoomSendChatMessage(text)) return "The game didn't send that (an owner rule or a forbidden word).";
		lastRun.set(stepKey(m, target), Date.now());
	}

	/**
	 * Runs the action if the game allows it right now; returns why not otherwise
	 * @param {QAAction} action
	 * @param {Character | null} target
	 * @returns {string | undefined}
	 */
	function runNow(action, target) {
		const res = findAllowed(target, action);
		if (res.error !== undefined) return res.error;
		if (!target) return;
		lastRun.set(stepKey(action, target), Date.now());
		// Same call the dialog makes when you click an activity
		ActivityRun(Player, target, res.group, res.itemActivity);
	}

	// ---------- sequences ----------
	// A short list of actions played in order on one person, a few seconds apart. You record one by doing the actions
	// (here or through the game's dialog); nothing plays until you click it, and one click plays it once.
	// Saved messages can be added as steps too (whispers go to the person it plays on).

	/** @type {{ seq: QASequence, step: number, member: number | null, token: number } | null} */
	let playing = null;
	let playToken = 0;
	/** @type {{ self: boolean, steps: QAStep[] } | null} */
	let recording = null;

	/**
	 * @param {QASequence} seq
	 * @param {Character | null} target
	 */
	async function playSequence(seq, target) {
		if (recording) return ui.toast("Finish recording first.");
		if (!target) return ui.toast("Your target isn't in this room right now.");
		const token = ++playToken;
		const member = target.IsPlayer() ? null : (target.MemberNumber ?? null);
		playing = { seq, step: 0, member, token };
		ui.refreshSoon();
		// A step that isn't possible right now (gagged, arms tied, ...) is skipped, without waiting the gap for it;
		// only you or them leaving the room stops the sequence
		/** @type {number[]} */
		const skipped = [];
		let ran = 0;
		// The same person throughout: if they leave, the sequence stops instead of going to someone else
		const person = () => (member == null ? Player : roomCharacters().find((c) => c.MemberNumber === member) || null);
		const gone = () => {
			if (CurrentScreen !== "ChatRoom") return `"${seq.name}" stopped: you left the room.`;
			if (!person()) return `"${seq.name}" stopped: your target left.`;
		};
		try {
			for (let i = 0; i < seq.steps.length; i++) {
				if (playing?.token !== token) return;
				const step = seq.steps[i];
				let why = gone();
				if (why) return ui.toast(why);
				if (checkStep(person(), step).error !== undefined) {
					skipped.push(i + 1);
					continue;
				}
				playing.step = i;
				ui.refreshSoon();
				if (ran > 0) await sleep(Math.max(1, Number(seq.gapSec) || 3) * 1000);
				if (playing?.token !== token) return;
				const wait = cooldownLeft(step, person());
				if (wait > 0) await sleep(wait);
				if (playing?.token !== token) return;
				why = gone();
				if (why) return ui.toast(why);
				// Things may have changed during the wait: still skip rather than stop
				if (runStep(step, person())) skipped.push(i + 1);
				else ran++;
			}
			if (!ran) ui.toast(`"${seq.name}": none of its steps is possible right now.`);
			else if (skipped.length) ui.toast(`"${seq.name}": skipped step${skipped.length > 1 ? "s" : ""} ${skipped.join(", ")} (not possible right now).`);
		} finally {
			if (playing?.token === token) playing = null;
			ui.refreshSoon();
		}
	}

	function stopSequence() {
		playing = null;
		playToken++;
		ui.refreshSoon();
	}

	// Record activities done through the normal dialog too, so they show up under Recent
	mod.hookFunction("ActivityRun", 0, (args, next) => {
		try {
			const [actor, acted, group, itemActivity] = args;
			if (actor?.IsPlayer?.() && acted && group?.Name && itemActivity?.Activity?.Name) {
				/** @type {QAAction} */
				const action = { activity: itemActivity.Activity.Name, group: group.Name, self: !!acted.IsPlayer() };
				if (itemActivity.Item?.Asset?.Name) action.item = itemActivity.Item.Asset.Name;
				settings.recent = [action, ...settings.recent.filter((a) => !sameAction(a, action))].slice(0, MAX_RECENT);
				saveSettings();
				// While recording, a sequence's own playback can't be running, so everything here is yours
				if (recording) {
					if (!!action.self !== recording.self) ui.toast(recording.self ? "Recording actions on yourself: that one wasn't added." : "Recording actions on others: that one wasn't added.");
					else if (recording.steps.length >= MAX_SEQ_STEPS) ui.toast(`Up to ${MAX_SEQ_STEPS} steps.`);
					else recording.steps.push({ ...action });
				}
				ui.refreshSoon();
			}
		} catch (e) {
			console.warn(TAG, "recent capture failed", e);
		}
		return next(args);
	});

	// ---------- UI ----------

	/**
	 * An element with attributes (class, on<event> listeners, the rest as attributes; null/false left out) and children
	 * (nodes, text, arrays of them; null/false left out)
	 * @template {keyof HTMLElementTagNameMap} K
	 * @param {K} tag
	 * @param {Record<string, any>} [attrs]
	 * @param {...any} children
	 * @returns {HTMLElementTagNameMap[K]}
	 */
	const h = (tag, attrs = {}, ...children) => {
		const el = document.createElement(tag);
		for (const [k, v] of Object.entries(attrs)) {
			if (v == null || v === false) continue;
			if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
			else if (k === "class") el.className = v;
			else el.setAttribute(k, v === true ? "" : v);
		}
		for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
		return el;
	};

	// The frame (header, open/close, position, width) is the shared dock from bc-dock.js; this styles our content.
	const CSS = `
#qa-body{display:flex;flex-direction:column;gap:3px;padding-top:2px}
#qa-body button.off{opacity:.4}
#qa-body button.sel{background:var(--bcd-line,#6b4f85);border-color:var(--bcd-hi,#9a7bb8)}
#qa-body select{width:100%;min-width:0}
.qa-col{display:flex;flex-direction:column;gap:3px}
.qa-head{color:var(--bcd-muted,#a99fc0);font-size:10px;text-transform:uppercase;letter-spacing:.05em;margin:5px 0 0}
.qa-head:first-child{margin-top:0}
.qa-lbl{color:#999;font-size:11px}
.qa-opts{margin-top:6px;padding-top:4px;border-top:1px solid var(--bcd-line-soft,#3a2e47);display:flex;flex-direction:column;gap:4px}
.bcd-ico.sel{color:var(--bcd-accent,#c9a8ff)}
#qa-body .qa-wide{width:100%;text-align:left}
.qa-act{position:relative;display:flex;align-items:center;width:100%;text-align:left;min-width:0}
.qa-act .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qa-act .k{color:var(--bcd-accent,#c9a8ff);font-size:10px;margin-right:5px;flex:none}
.qa-act[draggable]{cursor:grab}
.qa-act.drop{outline:2px dashed var(--bcd-accent,#c9a8ff);outline-offset:1px}
.qa-act .x{margin-left:6px;color:#aaa;flex:none}
.qa-act .x:hover{color:#fff}
.qa-seq.play{border-color:var(--bcd-accent,#c9a8ff)}
.qa-rec{border:1px solid #a0507a;border-radius:6px;padding:4px;display:flex;flex-direction:column;gap:3px}
.qa-rec .qa-lbl b{color:#ff7aa8}
.qa-edit{border:1px solid var(--bcd-line-soft,#3a2e47);border-radius:6px;padding:4px;display:flex;flex-direction:column;gap:3px}
.qa-edit input,.qa-rec input{width:100%;min-width:0;box-sizing:border-box}
.qa-step{display:flex;align-items:center;gap:4px;font-size:.9em}
.qa-step .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qa-step .x{color:#aaa;cursor:pointer;flex:none}
.qa-step .x:hover{color:#fff}
.qa-step .x.no{visibility:hidden}
.qa-step[draggable]{cursor:grab}
.qa-step.drop,.qa-rec.drop,.qa-edit.drop{outline:2px dashed var(--bcd-accent,#c9a8ff);outline-offset:1px}
.qa-msg .k{font-size:11px}
.qa-row{display:flex;gap:3px}
.qa-row>*{flex:1}
#qa-toast{position:fixed;z-index:10003;left:50%;bottom:70px;transform:translateX(-50%);background:#3b2033;color:#fff;border:1px solid #a0507a;
	border-radius:6px;padding:6px 12px;font:13px system-ui,sans-serif;pointer-events:none;transition:opacity .3s}
`;

	const ui = (() => {
		/** @type {BCDockHandle | null} */
		let panel = null; // our panel in the shared dock
		/** @type {HTMLElement | null} */
		let bar = null; // the panel's body element
		let inRoom = false;
		/** @type {Character | null} */
		let target = null; // Character, looked up from `chosen` on every tick (null while they're not in the room)
		// Who you picked in the Target menu, by member number (null: yourself). Only that menu changes it: not opening
		// someone's dialog, not people coming and going, not the game replacing its character objects on a room sync.
		/** @type {number | null} */
		let chosen = null;
		let chosenName = "";
		let pickerOpen = false;
		let pickerGroup = "";
		let lastSig = "";
		/** @type {ReturnType<typeof setTimeout> | undefined} */
		let refreshTimer;
		/** @type {HTMLDivElement | null} */
		let toastEl = null;
		/** @type {ReturnType<typeof setTimeout> | undefined} */
		let toastTimer;
		/** @type {number | null} */
		let dragging = null; // index into settings.favorites while a favorite is being dragged
		// What's being dragged toward a sequence: a favorite, recent or saved message to add, or one of its own steps to move
		/** @type {{ step: QAStep } | { steps: QAStep[], index: number } | null} */
		let dragStep = null;
		let optsOpen = false; // the ⚙ settings block
		/** @type {QASequence | null} */
		let editing = null; // the sequence open for editing (✎)
		let recName = "";
		let composeOpen = false; // the "Write a message" box
		/** @type {QAMessage} */
		const draft = { text: "", mode: "chat" };
		let editingMsg = -1; // index into settings.messages open for editing (✎)

		/** @param {string} msg */
		function toast(msg) {
			const el = toastEl || (toastEl = h("div", { id: "qa-toast" }));
			if (!el.isConnected) document.body.append(el);
			el.textContent = msg;
			el.style.opacity = "1";
			clearTimeout(toastTimer);
			toastTimer = setTimeout(() => (el.style.opacity = "0"), 2500);
		}

		function mount() {
			document.head.append(h("style", { id: "qa-style" }, CSS));
			if (!window.BCDock) return console.warn(TAG, "bc-dock.js isn't loaded (the Nightstand script brings it), so there's no bar");
			panel = BCDock.add({ id: "quick-actions", title: "Quick Actions", icon: "⚡", order: 20, version: MOD_INFO.version, width: 190, minWidth: 150, maxWidth: 240, alignStart: true, visible: false, onToggle: () => render() });
			bar = panel.body || null;
			if (bar) bar.id = "qa-body";
		}

		function unmount() {
			document.getElementById("qa-style")?.remove();
			panel?.remove();
			toastEl?.remove();
			panel = bar = null;
		}

		function applyScale() {
			if (bar) bar.style.fontSize = `${Math.round(13 * (settings.scale || 1))}px`;
		}

		/** @param {number} delta */
		function setScale(delta) {
			settings.scale = Math.min(1.6, Math.max(0.7, Math.round(((settings.scale || 1) + delta) * 10) / 10));
			applyScale();
			saveSettings();
		}

		const signature = () =>
			[roomCharacters().map((c) => c.MemberNumber).join(","), target?.MemberNumber, chosen, panel?.isOpen(), pickerOpen, playing ? `${playing.token}:${playing.step}` : "", recording?.steps.length ?? -1].join("|");

		// Called on a timer: show/hide with the chat room, follow the character you click, re-render on changes
		function tick() {
			if (!panel) return;
			inRoom = CurrentScreen === "ChatRoom" && !!Player.MemberNumber;
			panel.setVisible(inRoom);
			if (!inRoom) return;
			const chars = roomCharacters();
			// If they step out, actions wait (nothing falls back to you) and pick them up again when they're back
			target = chosen == null || chosen === Player.MemberNumber ? chars.find((c) => c.IsPlayer()) || Player : chars.find((c) => c.MemberNumber === chosen) || null;
			if (signature() !== lastSig) render();
		}

		function refreshSoon() {
			clearTimeout(refreshTimer);
			refreshTimer = setTimeout(() => {
				// Re-rendering would close a dropdown the user is in the middle of using
				if (!bar || dragging != null || dragStep || (bar.contains(document.activeElement) && /^(SELECT|INPUT)$/.test(document.activeElement?.tagName || ""))) return;
				render();
			}, 50);
		}

		function render() {
			if (!panel || !bar) return;
			lastSig = signature();
			panel.setSummary(target ? `→ ${target.IsPlayer() ? "you" : typeof CharacterNickname === "function" ? CharacterNickname(target) : target.Name}` : chosen != null ? `→ ${chosenName} (not here)` : "");
			panel.actions?.replaceChildren(
				h("button", { class: "bcd-ico", title: "Smaller text", onclick: () => setScale(-0.1) }, "A−"),
				h("button", { class: "bcd-ico", title: "Larger text", onclick: () => setScale(0.1) }, "A+"),
				h("button", { class: `bcd-ico${optsOpen ? " sel" : ""}`, title: "Quick Actions settings", onclick: () => ((optsOpen = !optsOpen), render()) }, "⚙")
			);
			applyScale();
			if (!panel.isOpen()) return bar.replaceChildren();
			const chars = roomCharacters();

			const isSelf = !!target?.IsPlayer();
			const favs = settings.favorites.filter((a) => !!a.self === isSelf);
			const recent = settings.recent.filter((a) => !!a.self === isSelf && !settings.favorites.some((f) => sameAction(f, a)));

			// Re-rendering replaces the message box: keep the cursor in it if you're typing
			const ae = /** @type {HTMLInputElement | null} */ (document.activeElement);
			const caret = ae?.id === "qa-msg" && bar.contains(ae) ? [ae.selectionStart, ae.selectionEnd] : null;

			// One narrow column: target dropdown, then the actions one per line, so it covers as little of the room as possible
			bar.replaceChildren(...[
				h("div", { class: "qa-head" }, "Target"),
				h(
					"select",
					{
						title: "Who the actions are done to. It stays on them until you pick someone else here.",
						onchange: (/** @type {Event & { target: HTMLSelectElement }} */ e) => {
							const c = chars.find((x) => String(x.MemberNumber) === e.target.value);
							if (c) {
								chosen = c.IsPlayer() ? null : (c.MemberNumber ?? null);
								chosenName = nameOf(c);
								target = c;
							}
							e.target.blur();
							render();
						},
					},
					// Someone you picked who has stepped out stays selected, so nothing goes to anyone else by accident
					!target && chosen != null ? h("option", { value: "", selected: true, disabled: true }, `${chosenName} (not here)`) : null,
					chars.map((c) => h("option", { value: String(c.MemberNumber), selected: !!target && c.MemberNumber === target.MemberNumber }, nameOf(c)))
				),
				h("div", { class: "qa-head" }, "Favorites"),
				h("div", { class: "qa-col" }, favs.length ? favs.map((a) => actionButton(a, settings.favorites.indexOf(a), true)) : h("span", { class: "qa-lbl" }, "Pin actions with ☆")),
				h("div", { class: "qa-head" }, "Messages"),
				renderMessages(),
				h("div", { class: "qa-head" }, "Sequences"),
				renderSequences(isSelf),
				recent.length ? h("div", { class: "qa-head" }, "Recent") : null,
				recent.length ? h("div", { class: "qa-col" }, recent.map((a) => actionButton(a, -1, false))) : null,
				h("button", { class: "qa-wide", style: "margin-top:5px", onclick: () => ((pickerOpen = !pickerOpen), render()) }, pickerOpen ? "Close picker" : "+ Find an action"),
				pickerOpen ? renderPicker() : null,
				optsOpen ? renderOpts() : null
			].filter((x) => x != null));
			if (caret) focusComposer(caret);
		}

		/** @param {Character} c */
		const nameOf = (c) => (c.IsPlayer() ? "Me" : typeof CharacterNickname === "function" ? CharacterNickname(c) : c.Name);

		/** @param {(number | null)[]} [caret] */
		function focusComposer(caret) {
			const el = /** @type {HTMLInputElement | null} */ (document.getElementById("qa-msg"));
			if (!el) return;
			el.focus();
			const end = el.value.length;
			el.setSelectionRange(caret?.[0] ?? end, caret?.[1] ?? end);
		}

		// ---------- messages ----------
		// Presets send with one click; whispers go to the current target. "+ Write a message" sends one now or saves it (☆).

		function renderMessages() {
			const msgs = (settings.messages ||= []);
			const col = h("div", { class: "qa-col" });
			msgs.forEach((m, i) => {
				const err = messageError(m, target);
				col.append(
					h(
						"button",
						{
							...stepDragSource(m),
						class: `qa-act qa-msg${err ? " off" : ""}`,
							title: err || `${modeLabel(m.mode)}: ${m.text}`,
							onclick: (/** @type {MouseEvent} */ e) => {
								if (/** @type {HTMLElement} */ (e.target).classList.contains("x")) return;
								if (err) return toast(err);
								runAction(m, target);
								refreshSoon();
							},
						},
						h("span", { class: "k" }, MODE_ICON[m.mode] || ""),
						h("span", { class: "t" }, m.text),
						h("span", { class: "x", title: "Edit", onclick: () => ((editingMsg = editingMsg === i ? -1 : i), render()) }, "✎")
					)
				);
				if (editingMsg === i) col.append(renderMsgEdit(m, i));
			});
			col.append(
				h(
					"button",
					{
						class: "qa-wide",
						onclick: () => {
							composeOpen = !composeOpen;
							render();
							if (composeOpen) focusComposer();
						},
					},
					composeOpen ? "Close message" : "+ Write a message"
				)
			);
			if (composeOpen) col.append(renderComposer());
			return col;
		}

		/** @param {QAMsgMode} mode */
		function modeLabel(mode) {
			if (mode !== "whisper") return MODE_NAME[mode];
			return target && !target.IsPlayer() ? `Whisper to ${nameOf(target)}` : "Whisper (to the target)";
		}

		/**
		 * @param {QAMsgMode} value
		 * @param {(mode: QAMsgMode) => void} onPick
		 */
		function modeSelect(value, onPick) {
			return h(
				"select",
				{
					title: "Say it in the room, emote it (*...), or whisper it to whoever the Target menu has",
					onchange: (/** @type {Event & { target: HTMLSelectElement }} */ e) => {
						e.target.blur();
						onPick(/** @type {QAMsgMode} */ (e.target.value));
					},
				},
				/** @type {QAMsgMode[]} */ (["chat", "emote", "whisper"]).map((m) => h("option", { value: m, selected: m === value }, `${MODE_ICON[m]} ${modeLabel(m)}`))
			);
		}

		/** @param {Record<string, any>} attrs */
		const msgInput = (attrs) =>
			h("input", {
				type: "text",
				maxlength: String(MAX_MSG_LEN),
				// Keys typed here are ours: the game's chat shortcuts mustn't grab them
				onkeyup: (/** @type {KeyboardEvent} */ e) => e.stopPropagation(),
				onkeypress: (/** @type {KeyboardEvent} */ e) => e.stopPropagation(),
				...attrs,
			});

		function renderComposer() {
			const send = () => {
				/** @type {QAMessage} */
				const m = { text: draft.text.trim(), mode: draft.mode };
				if (!m.text) return toast("Write something first.");
				if (!runAction(m, target)) return;
				draft.text = "";
				render();
				focusComposer();
			};
			const save = () => {
				const msgs = (settings.messages ||= []);
				const text = draft.text.trim();
				if (!text) return toast("Write something first.");
				if (msgs.some((m) => m.text === text && m.mode === draft.mode)) return toast("That message is already saved.");
				if (msgs.length >= MAX_MSGS) return toast(`Up to ${MAX_MSGS} saved messages.`);
				msgs.push({ text, mode: draft.mode });
				draft.text = "";
				saveSettings();
				render();
			};
			return h(
				"div",
				{ class: "qa-edit" },
				msgInput({
					id: "qa-msg",
					placeholder: draft.mode === "emote" ? "smiles (Enter sends)" : "Message (Enter sends)",
					value: draft.text,
					oninput: (/** @type {Event & { target: HTMLInputElement }} */ e) => (draft.text = e.target.value),
					onkeydown: (/** @type {KeyboardEvent} */ e) => {
						e.stopPropagation();
						if (e.key === "Enter" && !e.isComposing) {
							e.preventDefault();
							send();
						}
					},
				}),
				modeSelect(draft.mode, (mode) => {
					draft.mode = mode;
					render();
				}),
				h("div", { class: "qa-row" }, h("button", { title: "Send it now", onclick: send }, "Send"), h("button", { title: "Save it as a one-click message (not sent)", onclick: save }, "☆ Save"))
			);
		}

		/**
		 * @param {QAMessage} m
		 * @param {number} i
		 */
		function renderMsgEdit(m, i) {
			const msgs = /** @type {QAMessage[]} */ (settings.messages);
			return h(
				"div",
				{ class: "qa-edit" },
				msgInput({
					value: m.text,
					onkeydown: (/** @type {KeyboardEvent & { target: HTMLInputElement }} */ e) => {
						e.stopPropagation();
						if (e.key === "Enter") e.target.blur();
					},
					onchange: (/** @type {Event & { target: HTMLInputElement }} */ e) => {
						m.text = e.target.value.trim() || m.text;
						saveSettings();
						render();
					},
				}),
				modeSelect(m.mode, (mode) => {
					m.mode = mode;
					saveSettings();
					render();
				}),
				h("div", { class: "qa-lbl" }, "Sequences keep their own copy."),
				h(
					"div",
					{ class: "qa-row" },
					h("button", { onclick: () => ((editingMsg = -1), render()) }, "Done"),
					confirmDelete(() => {
						msgs.splice(i, 1);
						editingMsg = -1;
						saveSettings();
						render();
					})
				)
			);
		}

		/**
		 * @param {QAAction} a
		 * @param {number} favIndex its place in settings.favorites (-1: not a favorite)
		 * @param {boolean} isFav
		 */
		function actionButton(a, favIndex, isFav) {
			const res = findAllowed(target, a);
			const hotkey = isFav ? favHotkey(a) : 0;
			const dragHandlers = isFav
				? {
					draggable: "true",
					ondragstart: (/** @type {DragEvent} */ e) => {
						dragging = favIndex;
						dragStep = { step: a }; // can also go into a sequence that's open
						if (!e.dataTransfer) return;
						e.dataTransfer.effectAllowed = "copyMove";
						e.dataTransfer.setData("text/plain", String(favIndex));
					},
					ondragend: () => ((dragging = null), (dragStep = null)),
					ondragover: (/** @type {DragEvent & { currentTarget: HTMLElement }} */ e) => {
						if (dragging == null || dragging === favIndex) return;
						e.preventDefault();
						e.currentTarget.classList.add("drop");
					},
					ondragleave: (/** @type {DragEvent & { currentTarget: HTMLElement }} */ e) => e.currentTarget.classList.remove("drop"),
					ondrop: (/** @type {DragEvent} */ e) => {
						e.preventDefault();
						moveFavorite(dragging, favIndex);
						dragging = null;
					},
				}
				: stepDragSource(a);
			return h(
				"button",
				{
					...dragHandlers,
					// Not `disabled`: a disabled button swallows clicks on its unpin ×
					class: `qa-act${res.error ? " off" : ""}`,
					title: res.error || `${actionLabel(a, target)}${a.item ? ` (with ${a.item})` : ""}`,
					onclick: (/** @type {MouseEvent} */ e) => {
						if (/** @type {HTMLElement} */ (e.target).classList.contains("x")) return;
						if (res.error) return toast(res.error);
						runAction(a, target);
						refreshSoon();
					},
				},
				hotkey ? h("span", { class: "k" }, `${hotkey}`) : null,
				h("span", { class: "t" }, actionLabel(a, target)),
				isFav
					? h("span", { class: "x", title: "Unpin", onclick: () => unpin(favIndex) }, "×")
					: h("span", { class: "x", title: "Pin to favorites", onclick: () => pin(a) }, "☆")
			);
		}

		/** @param {boolean} isSelf */
		function renderSequences(isSelf) {
			const seqs = (settings.sequences ||= []).filter((q) => !!q.self === isSelf);
			const col = h("div", { class: "qa-col" });
			for (const q of seqs) {
				const isPlaying = playing?.seq === q;
				// Steps that aren't possible are skipped when it plays; it's only greyed out when none is
				const errs = q.steps.map((s) => checkStep(target, s).error);
				const blocked = !!target && errs.every((e) => e !== undefined);
				col.append(
					h(
						"button",
						{
							class: `qa-act qa-seq${isPlaying ? " play" : ""}${!isPlaying && (blocked || !target) ? " off" : ""}`,
							title: isPlaying
								? "Click to stop"
								: !target
									? "Your target isn't in this room right now."
									: `${q.steps.map((s, i) => `${i + 1}. ${stepLabel(s, target)}${errs[i] !== undefined ? ` (skipped: ${errs[i]})` : ""}`).join("\n")}\n${q.gapSec} s apart${blocked ? "\n\nNone of its steps is possible right now." : ""}`,
							onclick: (/** @type {MouseEvent} */ e) => {
								if (/** @type {HTMLElement} */ (e.target).classList.contains("x")) return;
								if (isPlaying) return stopSequence();
								if (playing) stopSequence();
								void playSequence(q, target);
							},
						},
						h("span", { class: "k" }, isPlaying ? "■" : "▶"),
						h("span", { class: "t" }, isPlaying ? `${q.name} · ${(playing?.step ?? 0) + 1}/${q.steps.length}` : `${q.name} (${q.steps.length})`),
						h("span", { class: "x", title: "Edit", onclick: () => ((editing = editing === q ? null : q), render()) }, "✎")
					)
				);
				if (editing === q) col.append(renderEdit(q));
			}
			if (recording) col.append(renderRecording());
			else if (seqs.length < MAX_SEQS_PER_SIDE)
				col.append(
					h(
						"button",
						{
							class: "qa-wide",
							title: `Do the actions in order, here or through the game's dialog, or drag Favorites, Recent and Messages in, then save. Up to ${MAX_SEQ_STEPS} steps.`,
							onclick: () => {
								if (playing) stopSequence();
								recording = { self: isSelf, steps: [] };
								recName = "";
								editing = null;
								render();
							},
						},
						`● Record ${isSelf ? "on me" : "on others"}`
					)
				);
			return col;
		}

		// ---------- editing a sequence's steps ----------
		// Steps are dragged to reorder (or moved with ▲▼); a favorite, recent or saved message dragged onto a step goes in
		// before it, dropped anywhere else in the box it goes at the end.

		/**
		 * Makes a favorite, recent or saved message draggable into a sequence (a copy goes in)
		 * @param {QAStep} step
		 */
		function stepDragSource(step) {
			return {
				draggable: "true",
				ondragstart: (/** @type {DragEvent} */ e) => {
					dragStep = { step };
					if (!e.dataTransfer) return;
					e.dataTransfer.effectAllowed = "copy";
					e.dataTransfer.setData("text/plain", "qa-step");
				},
				ondragend: () => (dragStep = null),
			};
		}

		/**
		 * Adds a copy of a step; says why not when it doesn't fit this sequence
		 * @param {QAStep[]} steps
		 * @param {boolean} self whether the sequence is on yourself
		 * @param {QAStep} step
		 * @param {number} [at] insert before this step (default: at the end)
		 */
		function addStep(steps, self, step, at = steps.length) {
			if (steps.length >= MAX_SEQ_STEPS) return (toast(`Up to ${MAX_SEQ_STEPS} steps.`), false);
			if (isMsg(step)) {
				if (self && step.mode === "whisper") return (toast("A whisper needs someone else: add it to a sequence on others."), false);
				steps.splice(at, 0, { text: step.text, mode: step.mode });
			} else {
				if (!!step.self !== self) return (toast(self ? "This sequence is on yourself: that action is on others." : "This sequence is on others: that action is on yourself."), false);
				steps.splice(at, 0, { ...step });
			}
			return true;
		}

		/**
		 * @param {QAStep[]} steps
		 * @param {number} from
		 * @param {number} to
		 */
		function moveStep(steps, from, to) {
			if (from === to || !steps[from] || to < 0 || to >= steps.length) return false;
			const [s] = steps.splice(from, 1);
			steps.splice(to, 0, s);
			return true;
		}

		/**
		 * What a drop does to these steps (false: nothing)
		 * @param {QAStep[]} steps
		 * @param {boolean} self
		 * @param {number} [at] the step dropped on (default: the end)
		 */
		function dropStep(steps, self, at) {
			const d = dragStep;
			dragStep = null;
			if (!d) return false;
			if ("steps" in d) return d.steps === steps && moveStep(steps, d.index, at ?? steps.length - 1);
			return addStep(steps, self, d.step, at);
		}

		/** @param {QAStep[]} steps */
		const canDrop = (steps) => !!dragStep && (!("steps" in dragStep) || dragStep.steps === steps);

		/**
		 * The recording / edit box: drop target for steps from Favorites, Recent and Messages
		 * @param {QAStep[]} steps
		 * @param {boolean} self
		 * @param {() => void} onChange
		 */
		function dropZone(steps, self, onChange) {
			return {
				ondragover: (/** @type {DragEvent & { currentTarget: HTMLElement }} */ e) => {
					if (!canDrop(steps)) return;
					e.preventDefault();
					e.currentTarget.classList.add("drop");
				},
				ondragleave: (/** @type {DragEvent & { currentTarget: HTMLElement }} */ e) => e.currentTarget.classList.remove("drop"),
				ondrop: (/** @type {DragEvent & { currentTarget: HTMLElement }} */ e) => {
					e.preventDefault();
					e.currentTarget.classList.remove("drop");
					dropStep(steps, self) ? onChange() : render();
				},
			};
		}

		/**
		 * One row per step: drag to reorder, ▲▼ to move, × to remove
		 * @param {QAStep[]} steps
		 * @param {boolean} self
		 * @param {() => void} onChange
		 * @param {number} minSteps a saved sequence keeps at least one step
		 */
		function stepRows(steps, self, onChange, minSteps) {
			/**
			 * @param {string} label
			 * @param {string} title
			 * @param {boolean} show
			 * @param {() => boolean | void} act
			 */
			const ctl = (label, title, show, act) =>
				h("span", { class: `x${show ? "" : " no"}`, title, onclick: () => show && act() !== false && onChange() }, label);
			return steps.map((s, i) =>
				h(
					"div",
					{
						class: "qa-step",
						draggable: "true",
						title: "Drag to move",
						ondragstart: (/** @type {DragEvent} */ e) => {
							dragStep = { steps, index: i };
							if (!e.dataTransfer) return;
							e.dataTransfer.effectAllowed = "move";
							e.dataTransfer.setData("text/plain", "qa-step");
						},
						ondragend: () => (dragStep = null),
						ondragover: (/** @type {DragEvent & { currentTarget: HTMLElement }} */ e) => {
							if (!canDrop(steps)) return;
							e.preventDefault();
							e.stopPropagation();
							e.currentTarget.classList.add("drop");
						},
						ondragleave: (/** @type {DragEvent & { currentTarget: HTMLElement }} */ e) => e.currentTarget.classList.remove("drop"),
						ondrop: (/** @type {DragEvent} */ e) => {
							e.preventDefault();
							e.stopPropagation(); // not the box's "add at the end" too
							dropStep(steps, self, i) ? onChange() : render();
						},
					},
					h("span", { class: "t", title: stepLabel(s, target) }, `${i + 1}. ${stepLabel(s, target)}`),
					ctl("▲", "Move up", i > 0, () => moveStep(steps, i, i - 1)),
					ctl("▼", "Move down", i < steps.length - 1, () => moveStep(steps, i, i + 1)),
					ctl("×", "Remove this step", steps.length > minSteps, () => void steps.splice(i, 1))
				)
			);
		}

		/**
		 * A dropdown of saved messages to add as a step (the same as dragging one in)
		 * @param {QAStep[]} steps
		 * @param {boolean} self
		 * @param {() => void} onChange
		 */
		function addMessageStep(steps, self, onChange) {
			const msgs = settings.messages || [];
			if (!msgs.length) return h("span", { class: "qa-lbl" }, "Saved messages (☆) can be added as steps too.");
			return h(
				"select",
				{
					title: "Add a saved message as the last step",
					onchange: (/** @type {Event & { target: HTMLSelectElement }} */ e) => {
						const m = msgs[Number(e.target.value)];
						e.target.blur();
						m && addStep(steps, self, m) ? onChange() : render();
					},
				},
				h("option", { value: "", selected: true }, "+ Add a message step"),
				msgs.map((m, i) => h("option", { value: String(i) }, `${MODE_ICON[m.mode] || ""} ${m.text.length > 40 ? `${m.text.slice(0, 40)}…` : m.text}`))
			);
		}

		function renderRecording() {
			const rec = /** @type {{ self: boolean, steps: QAStep[] }} */ (recording);
			return h(
				"div",
				{ class: "qa-rec", ...dropZone(rec.steps, rec.self, render) },
				h("span", { class: "qa-lbl" }, h("b", {}, "● Recording"), ` ${rec.steps.length} step${rec.steps.length === 1 ? "" : "s"}: do the actions now, or drag them in`),
				stepRows(rec.steps, rec.self, render, 0),
				addMessageStep(rec.steps, rec.self, render),
				h("input", { type: "text", placeholder: "Name", maxlength: "30", value: recName, oninput: (/** @type {Event & { target: HTMLInputElement }} */ e) => (recName = e.target.value) }),
				h(
					"div",
					{ class: "qa-row" },
					h(
						"button",
						{
							onclick: () => {
								if (!rec.steps.length) return toast("Do at least one action first.");
								/** @type {QASequence} */
								const q = { name: recName.trim() || `Sequence ${(settings.sequences || []).length + 1}`, self: rec.self, steps: rec.steps, gapSec: 3 };
								(settings.sequences ||= []).push(q);
								recording = null;
								saveSettings();
								render();
							},
						},
						"Save"
					),
					h("button", { onclick: () => ((recording = null), render()) }, "Cancel")
				)
			);
		}

		/** @param {QASequence} q */
		function renderEdit(q) {
			const list = /** @type {QASequence[]} */ (settings.sequences);
			const changed = () => (saveSettings(), render());
			return h(
				"div",
				{ class: "qa-edit", ...dropZone(q.steps, !!q.self, changed) },
				h("input", {
					type: "text",
					maxlength: "30",
					value: q.name,
					onchange: (/** @type {Event & { target: HTMLInputElement }} */ e) => {
						q.name = e.target.value.trim() || q.name;
						saveSettings();
						render();
					},
				}),
				stepRows(q.steps, !!q.self, changed, 1),
				addMessageStep(q.steps, !!q.self, changed),
				h("div", { class: "qa-lbl" }, "Drag Favorites, Recent or Messages here to add them."),
				h(
					"label",
					{ class: "qa-lbl", title: "Time between two steps" },
					"Gap ",
					h(
						"select",
						{
							style: "width:auto",
							onchange: (/** @type {Event & { target: HTMLSelectElement }} */ e) => {
								q.gapSec = Number(e.target.value);
								saveSettings();
								e.target.blur();
							},
						},
						GAP_CHOICES.map((v) => h("option", { value: v, selected: v === q.gapSec }, `${v} s`))
					)
				),
				h(
					"div",
					{ class: "qa-row" },
					h("button", { onclick: () => ((editing = null), render()) }, "Done"),
					confirmDelete(() => {
						if (playing?.seq === q) stopSequence();
						list.splice(list.indexOf(q), 1);
						editing = null;
						saveSettings();
						render();
					})
				)
			);
		}

		// Delete asks for a second click
		/** @param {() => void} onConfirm */
		function confirmDelete(onConfirm) {
			let armed = false;
			const b = h(
				"button",
				{
					onclick: () => {
						if (armed) return onConfirm();
						armed = true;
						b.textContent = "Sure?";
						setTimeout(() => {
							armed = false;
							b.textContent = "Delete";
						}, 3000);
					},
				},
				"Delete"
			);
			return b;
		}

		// Alt+1..9 fire the favorites visible for the current target, in order
		/** @param {QAAction} a */
		function favHotkey(a) {
			const isSelf = !!target?.IsPlayer();
			const i = settings.favorites.filter((f) => !!f.self === isSelf).indexOf(a);
			return i >= 0 && i < 9 ? i + 1 : 0;
		}

		/** @param {QAAction} a */
		function pin(a) {
			if (settings.favorites.some((f) => sameAction(f, a))) return;
			if (settings.favorites.filter((f) => !!f.self === !!a.self).length >= MAX_FAVS_PER_SIDE)
				return toast(`Up to ${MAX_FAVS_PER_SIDE} favorites ${a.self ? "on yourself" : "on others"}.`);
			settings.favorites.push({ ...a });
			saveSettings();
			render();
		}

		// Hotkeys follow list order, so dragging a favorite onto another one re-assigns Alt+#
		/**
		 * @param {number | null} from
		 * @param {number} to
		 */
		function moveFavorite(from, to) {
			if (from == null || from === to || !settings.favorites[from] || !settings.favorites[to]) return;
			const [item] = settings.favorites.splice(from, 1);
			settings.favorites.splice(to, 0, item);
			saveSettings();
			render();
		}

		/** @param {number} i */
		function unpin(i) {
			settings.favorites.splice(i, 1);
			saveSettings();
			render();
		}

		// Small settings block under the actions (⚙ in the header)
		function renderOpts() {
			const cur = Number(settings.cooldownSec) || 1.5;
			return h(
				"div",
				{ class: "qa-opts" },
				h("div", { class: "qa-head" }, "Settings"),
				h(
					"label",
					{ class: "qa-lbl", title: "The least time between two runs of the same action on the same person, so it can't be used to spam anyone" },
					"Repeat cooldown ",
					h(
						"select",
						{
							style: "width:auto",
							onchange: (/** @type {Event & { target: HTMLSelectElement }} */ e) => {
								settings.cooldownSec = Number(e.target.value);
								saveSettings();
								e.target.blur();
							},
						},
						COOLDOWN_CHOICES.map((v) => h("option", { value: v, selected: v === cur }, `${v} s`))
					)
				),
				h("div", { class: "qa-lbl" }, "Holding Alt+number doesn't repeat.")
			);
		}

		function renderPicker() {
			const t = target;
			if (!t) return null;
			if (!t.IsPlayer() && !ServerChatRoomGetAllowItem(Player, t)) return h("div", { class: "qa-lbl" }, `${t.Name} doesn't allow you to interact.`);
			const groups = /** @type {AssetItemGroup[]} */ (AssetGroup.filter((g) => g.Category === "Item" && g.Family === t.AssetFamily));
			const available = groups
				.map((g) => /** @type {[AssetItemGroup, ItemActivity[]]} */ ([g, ActivityAllowedForGroup(t, g.Name).filter((o) => !o.Blocked)]))
				.filter(([, acts]) => acts.length);
			if (!available.length) return h("div", { class: "qa-lbl" }, "No activities possible right now.");
			if (!available.some(([g]) => g.Name === pickerGroup)) pickerGroup = available[0][0].Name;
			const select = h(
				"select",
				{ onchange: (/** @type {Event & { target: HTMLSelectElement }} */ e) => ((pickerGroup = e.target.value), render()) },
				available.map(([g, acts]) => h("option", { value: g.Name, selected: g.Name === pickerGroup }, `${g.Description || g.Name} (${acts.length})`))
			);
			const list = available.find(([g]) => g.Name === pickerGroup)?.[1] || [];
			return h(
				"div",
				{ id: "qa-pick", class: "qa-col" },
				select,
				list.map((o) => {
					/** @type {QAAction} */
					const a = { activity: o.Activity.Name, group: /** @type {AssetGroupItemName} */ (pickerGroup), self: !!t.IsPlayer() };
					if (o.Item?.Asset?.Name) a.item = o.Item.Asset.Name;
					const pinned = settings.favorites.some((f) => sameAction(f, a));
					return h(
						"button",
						{
							class: "qa-act",
							title: o.Item?.Asset ? `with ${o.Item.Asset.Description}` : "",
							onclick: (/** @type {MouseEvent} */ e) => {
								if (/** @type {HTMLElement} */ (e.target).classList.contains("x")) return;
								runAction(a, t);
							},
						},
						h("span", { class: "t" }, activityLabel(a.activity)),
						h("span", { class: "x", title: pinned ? "Pinned" : "Pin to favorites", onclick: () => pin(a) }, pinned ? "★" : "☆")
					);
				})
			);
		}

		/** @param {KeyboardEvent} e */
		function onKey(e) {
			if (!panel || !inRoom || !e.altKey || e.ctrlKey || e.metaKey) return;
			const n = parseInt(e.key, 10);
			if (!(n >= 1 && n <= 9)) return;
			// Holding the key down auto-repeats it; only a fresh press counts
			if (e.repeat) return e.preventDefault();
			const isSelf = !!target?.IsPlayer();
			const a = settings.favorites.filter((f) => !!f.self === isSelf)[n - 1];
			if (!a) return;
			e.preventDefault();
			runAction(a, target);
			refreshSoon();
		}

		return { mount, unmount, tick, render, refreshSoon, toast, onKey };
	})();

	// ---------- wiring ----------

	ui.mount();
	/** @type {number | null} */
	let settingsLoadedFor = null;
	const tickTimer = setInterval(() => {
		// Settings live on the account, so (re)load them whenever a different account logs in
		if (Player.MemberNumber && settingsLoadedFor !== Player.MemberNumber) {
			settingsLoadedFor = Player.MemberNumber;
			loadSettings();
		}
		ui.tick();
	}, 400);
	// Restrictions change as items go on and off; re-check which buttons are possible
	const roomTimer = setInterval(() => ui.refreshSoon(), 3000);
	window.addEventListener("keydown", ui.onKey, true);

	window.QuickActions = {
		version: MOD_INFO.version,
		settings: () => settings,
		run: (/** @type {QAAction} */ action, /** @type {Character} */ target = Player) => runAction(action, target),
		unload() {
			stopSequence();
			clearInterval(tickTimer);
			clearInterval(roomTimer);
			window.removeEventListener("keydown", ui.onKey, true);
			ui.unmount();
			mod.unload();
			delete window.QuickActions;
		},
	};

	console.log(TAG, `v${MOD_INFO.version} loaded`);
})().catch((err) => console.error("[QuickActions]", err));
