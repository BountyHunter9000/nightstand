# Smooth Room

*Part of [Nightstand](../README.md).*

Keeps a busy room smooth. Animated items (blinking lights, moving parts, add-on effects such as tattoos and
shields) make the game rebuild that person's whole picture as often as the item asks, often every frame. With
several animated people in a room, that's most of them, every frame: the tab can drop to a few frames a second and
be disconnected by the server for not answering.

Smooth Room lets animated people be redrawn **at most twice a second** (by default) in your tab. Animations step
instead of flowing, and everything else stays as it was:

- items still show at once when they're put on, taken off or changed;
- the person you have a dialog open with (putting items on, changing them) is left at full speed;
- nothing changes for anyone else in the room, and nothing is sent.

In a 14-person room with animated items it took the tab from about 3 frames a second to about 40.

## /smoothroom

- `/smoothroom` shows the setting and the frame rate right now.
- `/smoothroom 250`, `500`, `1000` or `2000`: redraw animated people at most every that many milliseconds
  (4 times a second, twice, once, every 2 seconds).
- `/smoothroom off`: as often as the items ask, the game's own behaviour.

The choice is kept in this browser (`localStorage`, `SmoothRoom.floor`).

## How it works

One ModSDK hook on the game's `AnimationRequestRefreshRate`. Each animated item asks for the rate it wants; the
game keeps the fastest and rebuilds the person once that long has passed. Smooth Room raises a request that's
faster than the floor to the floor, plus a small random amount so people don't all come due on the same frame.
Nothing else in the game is touched.

## Console

`SmoothRoom.floor()`, `SmoothRoom.setFloor(ms)`, `SmoothRoom.unload()`.
