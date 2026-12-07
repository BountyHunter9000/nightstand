// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BountyHunter9000. Part of Nightstand: https://github.com/BountyHunter9000/nightstand
// Smooth Room for Bondage Club
// Animated items (blinking lights, moving parts, add-on effects) make the game rebuild that person's whole picture
// as often as the item asks, often every frame. In a busy room that's most people, every frame, and the tab slows to
// a crawl (and can be dropped by the server). This sets a floor on how often animated people are rebuilt in this
// tab (twice a second by default), through the game's own refresh-rate request. Nothing changes for anyone else, and items still update at once
// when they're put on or changed.
"use strict";

(async () => {

	// ModSDK: the full name groups the add-ons as "Nightstand: …" in mod lists, with a link to the add-on's folder
	const MOD_INFO = { name: "NS_SmoothRoom", fullName: "Nightstand: Smooth Room", version: "0.1.1", repository: "https://github.com/BountyHunter9000/nightstand/tree/main/bc-smooth-room" };
	const TAG = "[SmoothRoom]";
	const KEY = "SmoothRoom.floor";
	const DEFAULT_FLOOR = 500;
	/** @type {[number, string][]} the choices for /smoothroom: ms between rebuilds, and how it reads */
	const CHOICES = [
		[0, "off"],
		[250, "4 times a second"],
		[500, "twice a second"],
		[1000, "once a second"],
		[2000, "every 2 seconds"],
	];

	// Re-running the script (dev reload) replaces the previous instance
	if (window.SmoothRoom && typeof window.SmoothRoom.unload === "function") window.SmoothRoom.unload();

	/** @param {number} ms */
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	while (typeof bcModSdk === "undefined" || typeof AnimationRequestRefreshRate !== "function") await sleep(250);

	const mod = bcModSdk.registerMod(MOD_INFO);

	/** @returns {number} */
	function loadFloor() {
		try {
			const v = parseInt(localStorage.getItem(KEY) ?? "", 10);
			return CHOICES.some(([ms]) => ms === v) ? v : DEFAULT_FLOOR;
		} catch {
			return DEFAULT_FLOOR;
		}
	}
	let floor = loadFloor();
	/** @param {number} ms */
	function setFloor(ms) {
		floor = ms;
		try {
			localStorage.setItem(KEY, String(ms));
		} catch {
			// storage blocked: the choice lasts until the tab reloads
		}
	}

	// The game asks for the shortest rate any of a person's animated items wants, then rebuilds them only once that
	// long has passed. Raising the request to the floor slows the rebuilds and nothing else. A little random extra per
	// request spreads people out, so they don't all come due on the same frame. The person you have a dialog open
	// with (putting items on, changing them) is left at full speed.
	mod.hookFunction("AnimationRequestRefreshRate", 0, (args, next) => {
		const [C, rate] = args;
		if (floor > 0 && typeof rate === "number" && rate < floor && !(typeof CurrentCharacter !== "undefined" && C === CurrentCharacter))
			args[1] = floor + Math.floor(Math.random() * (floor / 4));
		return next(args);
	});

	// ---------- /smoothroom ----------

	/** @param {string} msg */
	function tell(msg) {
		if (typeof CurrentScreen !== "undefined" && CurrentScreen === "ChatRoom" && typeof ChatRoomSendLocal === "function") ChatRoomSendLocal(msg, 20_000);
		console.log(TAG, msg);
	}
	const label = (/** @type {number} */ ms) => CHOICES.find(([v]) => v === ms)?.[1] || `${ms} ms`;

	// Frames per second over a second and a half, for the status line
	function measureFps() {
		return new Promise((resolve) => {
			let n = 0;
			const start = performance.now();
			const step = () => {
				n++;
				if (performance.now() - start < 1500) requestAnimationFrame(step);
				else resolve(Math.round((n * 1000) / (performance.now() - start)));
			};
			requestAnimationFrame(step);
		});
	}

	const COMMAND = {
		Tag: "smoothroom",
		Description: "[off|250|500|1000|2000]: how often animated people are redrawn in this tab, in ms (no argument shows it and the frame rate)",
		Action: (/** @type {string} */ args) => {
			const a = String(args || "").trim().toLowerCase();
			const ms = a === "off" ? 0 : parseInt(a, 10);
			if (a && CHOICES.some(([v]) => v === ms)) {
				setFloor(ms);
				tell(`🎞 Smooth Room: animated people are now redrawn ${ms ? `at most ${label(ms)}` : "as often as their items ask (off)"}.`);
				return;
			}
			measureFps()
				.then((fps) =>
					tell(
						`🎞 Smooth Room: ${floor ? `animated people redrawn at most ${label(floor)}` : "off"} · ${fps} frames a second now. /smoothroom ${CHOICES.map(([v, t]) => (v ? v : t)).join(" | ")}`
					)
				)
				.catch(() => {});
		},
	};
	let commandAdded = false;
	function addCommand() {
		if (commandAdded || typeof Commands === "undefined" || typeof CommandCombine !== "function") return;
		commandAdded = true;
		if (Commands.some((c) => c.Tag === COMMAND.Tag)) return console.warn(TAG, "/smoothroom is already used by another add-on");
		CommandCombine([COMMAND]);
	}
	addCommand();
	const timer = setInterval(addCommand, 1000);

	window.SmoothRoom = {
		version: MOD_INFO.version,
		floor: () => floor,
		setFloor,
		unload() {
			clearInterval(timer);
			// Take /smoothroom with it, so a reloaded copy adds its own
			if (typeof Commands !== "undefined") {
				const i = Commands.indexOf(COMMAND);
				if (i >= 0) Commands.splice(i, 1);
			}
			mod.unload();
			delete window.SmoothRoom;
		},
	};

	console.log(TAG, `v${MOD_INFO.version} loaded (floor ${floor} ms)`);
})().catch((err) => console.error("[SmoothRoom]", err));
