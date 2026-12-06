# Presentation Timer (beta)

A keyboard-driven countdown timer for talks, conferences and live events. One window is the operator's controller; a second window shows a clean countdown on the stage display. It can step through a run sheet, play videos on another screen, and work with a Stream Deck (directly or through Bitfocus Companion) and with phones, tablets and other computers as remote controls or extra displays.

**Try it:** https://timer.sophtwhere.com/beta/

---

## Quick start

1. **Open the timer** in Chrome or Edge on the computer you'll operate from.
2. **Pick a duration**: click a preset (10, 20, 30, 45, 60, 90 min, 2h, 3h; **Up** counts up from zero), or type the minutes (e.g. `4` `5`) and press **Enter**. For hours, type `1` `:` `30` for 1 h 30 min.

   **Arm presets:** click the **Presets** label at the left of the button bar and it turns into a yellow **PRESETS ARM ONLY** badge. Presets (the bar's and the Stream Deck's) then only *arm* the timer: it shows the new time, paused and *Standing by*, and the time becomes the default. Press **Space**, **Resume** or the Stream Deck's **Start** key to start it. Click the badge again to go back to presets that start straight away.
3. **Press Space** to start. Press **Space** again any time to restart from the full duration.
4. **Show it on the stage screen**: press **R** (or click *display* at the bottom) to open the presenter window. Drag it to the stage display and press **F** for fullscreen.
5. **During the talk**:
   - **Ctrl+↑ / Ctrl+↓** adds or removes a minute.
   - **"** (or numpad **/**) pauses and resumes.
   - **C** sends a message to the presenter: type it and press **Enter**. Press **C** again to clear it.
   - **Q** (quiet) leaves only the countdown on the presenter's screen; **Q** again brings the rest back.
   - The countdown turns **orange** in the last minute and **red** once time is up, then counts the overtime.

That's all you need for most events. Everything below is optional.

---

## Button size (browser zoom)

The browser's zoom changes only the size of the **buttons**. The countdown, messages, run sheet dashboard and run sheet editor size themselves to the window and stay the same.

| | Mac | Windows / Linux |
|---|---|---|
| Bigger buttons | **Cmd +** | **Ctrl +** |
| Smaller buttons | **Cmd −** | **Ctrl −** |
| Back to normal | **Cmd 0** | **Ctrl 0** |

At normal zoom the buttons fit in one row on screens 1280 pixels wide or more. On a smaller screen, zoom out (e.g. to 90%) to keep them on one row. For a touchscreen or a far-away operator position, zoom in; the buttons wrap onto more rows and everything below moves down to make room. Chrome remembers the zoom for the site, so set it once.

## Keyboard reference

### Setting and starting

| Key | Action |
|---|---|
| digits, then **Enter** | Set the default duration in minutes (`:` separates hours, e.g. `1:30`; `.` for part of a minute, `1.5`; `..` for seconds, `1..30` is a minute and a half, `1:20..25` an hour, 20 minutes and 25 seconds) |
| digits, then **Space** | Start that duration once, without changing the default |
| **Space** | Start / restart with the default duration. In run sheet mode: the next item (like Page Down), unless you just typed a time |
| **Shift+Space** or **X** | Extend the running timer to the default duration |
| **Backspace** | Edit the typed duration (digits, then the `:`, then it closes) |
| **[** / **]** | Default duration −/+ 1 second |
| **{** / **}** | Default duration −/+ 1 minute |

### Adjusting a running timer

| Key | Action |
|---|---|
| **Ctrl+↑ / Ctrl+↓** | Add / remove 1 minute (applied immediately) |
| **↑ / ↓** | Add / remove 1 second. The timer runs fast or slow until it reaches the new time; **Ctrl+Enter** or the **catch up** button jumps straight there |
| **Shift+↑ / Shift+↓** | Move the start time earlier / later (changes elapsed time, not the end) |
| **← / →** | Shift the whole timer (start and end) by 1 second; with **Ctrl** or **Shift**, 1 minute (on a Mac use **Shift**: macOS keeps Ctrl+← / → for switching desktops) |
| **"** or numpad **/** | Pause / resume |
| **'** or **Tab** | Undo pauses (restore the original end time) |

### Display

| Key | Action |
|---|---|
| **R** | Open / close the presenter window |
| **F** | Fullscreen on / off |
| **Esc** | Cancels a duration being typed, or closes an open panel; otherwise fades out whatever is playing over 3 seconds: a walk-up sting, and a video, which then ends as if it had finished (a dropped video unloads and its countdown and message clear; a run sheet video goes back to its start, ready). In Chrome's full screen a tap does this too, and holding Esc leaves full screen. What's playing (a sting, a video or the line-up tone) also shows in a yellow bar with **Fade out** and **Stop**: on the timer's screen (above the run sheet editor when it's docked) and in the run sheet editor's own window. Esc in the editor fades too |
| **P** | Toggle presenter mode in this window (hides controls) |
| **S** | Single-screen mode: presenter view, fullscreen, in this window |
| **B** | Progress bar on / off |
| **T** | Show the time of day |
| **M** | Notices on / off: *last minute* and *time's up* on the presenter's screen (the **notices** button does the same and is lit while they're on; the words are set under **notice words** at the bottom) |
| **C** | Write a message for the presenter (**Enter** to show, **C** again to clear). In run sheet mode the item's name is shown when there's no message of yours: your message goes over it, and clearing yours brings the name back |
| **Q** | Quiet mode: only the countdown on the presenter's screens (no message, notice, time of day or progress bar) until **Q** again or the next run sheet item. Your own screen keeps them, dimmed, under a *QUIET* badge |
| **O** | Floating countdown overlay that stays on top of other apps (e.g. over PowerPoint's Presenter View): the same overlay as *Countdown overlay on another computer* below, with its shape, message and progress shade set in a small box under the buttons (it fades after 30 seconds; **Hide** puts it away). **O** again closes it. Keeps running with the timer minimized, so a Stream Deck can drive everything; the timer's keys also work while the overlay window or the presenter window has focus (Chrome/Edge). Opening the overlay needs the timer window itself (browsers only let the window you're typing in open a floating window): **O** in the presenter window closes it, but to open it press **O** on the timer. While the timer or the overlay has the keyboard, both show a blinking red ⌨ (with *Warning: timer still owns the keyboard* beside it for a few seconds; hover over the timer's for the message again), so you know to click back into PowerPoint before using the clicker or the keyboard. Opening it needs the key press or a click on the **overlay** button. |
| **?** or **F1** | This guide, shown over the timer (main screen only, not in presenter or single-screen mode). The *help* link at the bottom does the same |
| **E** | Run sheet editor: opens or closes it along the bottom of the screen (or opens its own window, if you chose that) |
| **Page Down / Page Up** | Run sheet mode: next item / back (on a Mac: Fn+↓ / Fn+↑). **Space** is next and **delete** (Backspace) is back too, here and in the run sheet editor, unless you're typing (a time on the timer, or a box in the editor, which turns navy while you type in one). Otherwise, in PowerPoint mode, Page Down restarts the timer |
| **^** | PowerPoint mode: a clicker's **Page Down** restarts the timer |
| **D** | Stream Deck layout editor |
| **Ctrl+S** | Edit the timer's styles (CSS); **Ctrl+S** again saves. Only the rules you add or change are saved, so updates to the timer still come through. **Ctrl+Shift+S** resets them |

### Clock accuracy

The **clock** badge under the button bar says what the timer's clock is running on: **internet** (green, checked against a time server when the page opened), **local** (yellow, this computer's own clock) or **manual** (blue, corrected by you). Click it to choose, and click it again to close the panel. If the computer goes offline (or can't reach the timer's server) the badge turns **red** and says so, e.g. *offline · clock synced 14:02*: the timer and its clock carry on, but phones, displays and Companion can't connect until it's back. Back online, it's green again (and fetches internet time if it couldn't before).

- **Internet** can only be picked when a time server answers. If none does, the timer runs on local and the badge turns yellow. **Sync now** tries again and goes back to internet if it works (**Shift+T** does the same).
- **Local** uses this computer's clock with no correction (**Shift+L**).
- **Manual** is for when you know this computer's clock is wrong: type the right time and press **Set time**, or add or take off a minute, 15 seconds or a second. The panel shows the correction and the corrected time. A successful sync replaces any correction you'd set with the internet time's, so Manual then starts from the right time, ready to tweak (to run the clock 30 seconds early, say).

Changing the clock doesn't disturb a running countdown: only the times of day move. A run sheet's planned times are clock times, so an automatic start that the corrected clock has just passed will fire.

---

## Run sheet

Load the show's running order and step through it with a presentation clicker, the Stream Deck, or the keyboard.

1. Press **E** (or click **run sheet**) to open the editor. (**Shift+click** on **run sheet** turns run sheet mode on or off without opening it; the button is lit while run sheet mode is on.) It opens along the bottom of the timer's screen: drag the bar along its top to make it taller or shorter, and **✕** (or **E** again, with the timer clicked) closes it. To work on another screen, click **⧉ Own window**: it opens in a window of its own, and the run sheet button opens it there from then on, until you click **⇲ Dock** in that window to put it back. The timer remembers which you chose, whether it was open and its height, over a reload. Its **?** button (or **F1**) shows this guide. (While you're typing in the editor, the keyboard is the editor's: click the countdown to give the timer its keys back.)
2. Paste your running order into **Add items** and click **Replace sheet**. Any of these work:
   - Rows copied from Excel or Google Sheets, with start times, names and/or durations in any order, with or without a header row.
   - A CSV file (**Open CSV…**).
   - One item per line, e.g. `9:00 Welcome` or `Keynote – 30 min`. Plain names work too: set **Minutes per item** (e.g. 20 per speaker).
3. Check the table and fix anything. Durations come from the gap to the next start time when they aren't given. A last row with only a start time (e.g. `17:00 Close`) is the finish time.

**Revising the running order:** **Replace sheet** again with the new version. A row that is an item already on the sheet stays that item, keeping its video or walk-up sting (and any playout computer's cues for it); its times come from the new version. Rows are matched by name (in order, so two items called *Panel* stay two), or exactly by the **Id** column that **Export CSV** adds: export, edit it in a spreadsheet (leave the Id column alone; new rows can leave it empty), and open it again. During the show, rows that have already run are left out.

**During the show** (run sheet mode on):

| | |
|---|---|
| **Next** (Page Down, clicker, deck key, editor button, phone) | Starts the next item: shows its name to the presenter, sets the timer to its duration and starts it. The start time goes into the log. It also clears a message you sent the last speaker and ends quiet mode. |
| **Back** (Page Up, deck key, editor button, phone) | Undoes the last Next exactly, as if it never happened: the previous countdown (including a pause), its duration, its item name, any message of yours and quiet mode come back. Press repeatedly to step back further. |
| **Space** | Restarts the current item's countdown, as usual. |
| **▶** on a row in the editor | Jumps straight to that item (Back undoes it). |

While the show is running, the order up to and including the current item is fixed, and an upcoming item can't be moved above the one running now (the ↑/↓ buttons grey out). The live dashboard, phones and log all follow that order. To stop an item happening, delete it; items further down can still be reordered.

**Two screens are enough:** put the timer on the stage display and press **P** so it shows only the countdown and message. Then keep the run sheet editor on your own screen and run the show from it, the clicker or the Stream Deck. The editor shows now/next, the log and ahead/behind.

The timer screen shows a three-line dashboard: **previous** (when it started and how long it ran), **now**, and **next** (its planned time). Below that is the schedule status, e.g. *Running 2:30 behind · finish ≈ 17:04*. Each item keeps its full planned duration even when the show is late; the status tells you how much to trim.

Ahead/behind is measured against the sheet's start times. If it has none, it's measured from when you started the first item. Until then, the editor (and the phones' run sheet display) shows the times as if the show started now, so you can see when everything would happen and when it would finish; they move on with the clock until the first **Next**.

The top of the editor shows the timer's countdown as it is now (yellow under a minute, red when over, *Paused* when paused), with **Pause** / **Resume** and **Restart**. Restart gives the current item its full time again from now (the default duration when the run sheet is off), for when the presenter walks on after a long introduction or the deck was loaded well before they took the stage. The item's start time in the log moves to the restart, and the show runs that much later. It doesn't start the video again. If you'd rather a stray click couldn't reset a talk, turn on **Restart needs a second click** under **Options** (on the right): then Restart asks for a second click within 2 seconds. Each computer remembers its own setting; it's off by default.

**Cancelled items:** **⊘** on an item still to come cancels it without deleting it: it stays in the run sheet, dimmed and struck through (on phones and playout computers too), and **Next** skips over it. It takes no time, so items after it without a start time of their own move up; an item with its own start time keeps it, which leaves a gap (start the next item early, or change the times). **↺** on it puts it back, if it wasn't cancelled after all. Items that have run, and the one running now, can't be cancelled. The exported CSV marks them in a *Cancelled* column, read back when you open it again.

**Editing during the show:** items that have finished are locked as they happened. **✕** on one hides it from the run sheet but keeps it (the log and the exported CSV still have it; *Show deleted* under the table shows them again, and **Reset show** drops them). The item running now keeps its start time. Its name can be changed, but because it's on the presenter's screen the editor asks first and only then shows the new name there; Cancel puts the old name back. Names of items still to come change without asking.

**Durations and end times:** an item that hasn't finished can be given either a duration or an end time (the **Ends** column): some producers think in hard outs, some in how long someone speaks, and the other one follows. Either way every start time after it moves by as much, to the end of the day. For the item running now it also moves its countdown, so the presenter sees the time they really have; a duration is refused if more than that has already gone, and an end time if it has already passed. Time added or taken off on the timer itself (Ctrl+arrows, ↑/↓, a phone, Companion) updates the duration in the run sheet the same way. A pause doesn't: it makes the show late instead (see below).

**Start times:** changing an item's start moves every start time after it by as much, to the end of the day, the same as a duration does. Clearing one moves nothing.

Changing the **start of the next item** is changing when the current one ends, and the items after it move by as much. A time that has already gone is refused. Otherwise the editor asks whether the countdown should end then too. *No* is fine (it just leaves a gap), but if the next item would then start before the current one is due to end, it asks again: do nothing, end the countdown at that time after all, or save the start anyway. A start saved over the current item is shown in red. To move the next item without moving the rest, change its start and then give it back its old end time.

**Times during the show:** once the show has started, the editor's **Start** and **Ends** columns show what really happened and what's expected, whether or not the sheet had start times to begin with. An item that has started shows the second it actually started (a Restart or ▶ counts as starting again), and a finished one when it ended. The item running now ends when its countdown does, pauses and changes included. Everything after it follows on from there, except that an item with a start time of its own waits for it when that's later (leaving a gap). Where that differs from the plan, the Status column shows the planned time (red if later, green if earlier). The timer's dashboard, the phones' run sheet display and *finish ≈* use the same times.

**Scaling several items:** to win back time (or fill some), click the numbers of two or more items still to come (Shift+click selects a range) and drag the **Scale** slider in the bar that appears: every selected item gets longer or shorter by the same percentage (to the nearest 15 seconds), and the table previews the result. The bar shows the time saved, when the last selected item would end, and whether the item after it can start on time; **Fit to …** finds the smallest change that gets it there. Nothing changes until **Apply**; **Cancel** (or Esc) leaves the sheet as it was. Within the selection the start times move with the new lengths, but items after the last selected one keep theirs, so lunch at 12:30 stays at 12:30 and the time saved catches up the lateness (or becomes a gap). Videos keep their length, so they can't be selected; nor can the item running now or finished ones. While the preview is up the table can't be edited, but Next and Back still work.

**Running late:** when the show is behind, the times still to come move later in all those places. Pausing the timer counts too: whatever is left on the clock still has to play out after Resume, so while it's paused the status line reads *Paused 1:20 · …* and every later time keeps moving, like the end time on the timer screen. Ahead of time, items with a start time of their own keep it; the rest move earlier. The same bar is in the run sheet editor opened from another computer.

The editor's **Show log** lists planned vs actual start times and how long each item ran, and **Export log CSV** saves it. **Export CSV** saves the sheet as Start, Name, Duration with every time filled in, and each item's Id (so a revised version opened with **Replace sheet** keeps its items). **Fill in times** writes the calculated times into the table. **Reset show** clears the log to run it again, and the **Run sheet mode** switch turns the whole thing off without deleting the sheet.

**Standing by:** after **Reset show** (in run sheet mode) the timer stands by for the first item: its full time, dimmed and paused, with its name as the message and **Standing by.** in place of the pause notice (on the presenter's screen, phones and the overlay; on your own screen it's in the run sheet panel, and the times read *will start at* / *will end at*). **Next**, **Resume** or **Space** starts the show. If the first item has a start time, the dashboard and the editor offer **Auto start at hh:mm**: ticked, the notice counts down (*Standing by to start in 5:23…*) and the show starts by itself at that time, even with the timer window minimized. It starts only on time: if the timer wasn't open then, it waits for Next.

**Hard starts:** any row with a start time has a tick box before it. Ticked, that item starts by itself when its time comes, whatever is running, as long as it's the next item; if items before it haven't run yet it doesn't jump ahead, and its row flashes red (the dashboard says why) until you deal with it. A ticked time is fixed: changes to earlier durations don't move it, and the start times after it stay put. The first row's tick is the **Auto start** above. The other ticks are dimmed until the show has started (you can set them up beforehand).

In run sheet mode the button bar leaves out the **Presets** (set durations with the keyboard, a Stream Deck or the run sheet); turn run sheet mode off to get them back.

## Stream Deck

Works with the Stream Deck **Mini**, **MK.2** (and original) and **XL**, straight from the browser with no Elgato software or plugin.

1. **Quit the Elgato Stream Deck app.** It holds the device otherwise.
2. Use **Chrome or Edge** on a desktop.
3. Press **D** (or click **deck**), then **Connect deck** and choose it in the browser's prompt.

It reconnects automatically after that. The **deck** button shows **deck ✓** while connected.

In the editor you can drag actions from the palette onto keys, set per-key labels and colours, and import or export layouts as JSON. Each model keeps its own layout. Useful actions include:

- **Presets** and **controls**: start, pause, ±1 min, ±15 s, clear pauses. **Your own presets:** click a preset key in the editor and type a **Duration** (minutes like `25`, `1:15` for 1 h 15 as on the timer, or `0:04:30`); the key labels itself from it ("25 min", "1 h 15") unless you type a label too. Drag a preset from the palette onto the key to put that one back. *Arm presets* turns Arm presets on and off (lit while on). The default layouts (MK.2 and XL) have the presets and *Keypad* along the top, Start in the bottom-right corner, and Arm presets beside it. A layout you've customised stays as it is (one you never changed follows the new default, on the phone's virtual XL too); **Reset defaults** in the editor brings these in.
- **Keypad**: drag the *Keypad* key (under Presets) onto your layout. Pressing it turns the MK.2 or XL into a number pad for typing any duration, the same way as on the keyboard: digits, `:` for hours (`1:25` is 1 h 25), `.` for decimals (two dots, `5..30`, for 5 min 30 s). **Start** starts it, **Set default** makes it the default, **Cancel** drops it (on the MK.2 that key is **⌫** while there's something typed, taking one character off at a time, and Cancel again once it's all gone); each puts your normal layout back. Start and Set default do nothing (and are dimmed) until a time is typed. Left a minute untouched, the keypad closes and drops a time typed on it, so it can't linger unseen; a time someone is typing on the keyboard stays. So one person can use the deck while another works in the run sheet editor. The XL shows the time as you type it (hours, minutes, seconds and what you typed); on the MK.2 it's on the Start and Set default keys. On the XL, **Update preset** saves the typed time to one of your preset keys: the deck shows only the preset keys, in blue; press one and it takes the time (and labels itself), or press any other key to go back to the keypad. Not on the Mini (no room).
- **Start + time** and **Pause + time** (the Mini's defaults; any deck): Start with the default duration under it ("1h 30m", or the time you're typing); Pause with the countdown above it and the pauses below, counting up while paused ("(1:23)", the key orange and reading *Resume*) and dimmed afterwards ("(+1:34)").
- **Countdown keys**: show the remaining time on the deck. *Min / Hr* and *Sec / Min* work as a pair: `01` `30` for 90 seconds, `1h` `25m` for 85 minutes, and `+00` `45` in overtime. *Timer* shows the whole time on one key.
- **Display toggles**: bar, clock and messages.
- **Messages**: drag a *Message* action onto a key, and its text field opens in the editor. Pressing the key shows that message on the presenter screen; pressing it again clears it. The key lights up while its message is showing. *Clear message* removes your message (in run sheet mode the item's name comes back), and *Type message* opens the on-screen message box. *Quiet* turns quiet mode on and off (lit while on). The XL comes with two examples (*Please wrap up*, *Time for questions*).
- **Run sheet**: *Back* (shows the item it goes back to, or *Before the show*), *Next* (shows the next item's name), *Now* (the item running now, with its length and when it started, e.g. *10 min · 21:03*; press it to pause or resume, and it shows *⏸ PAUSED* while paused) and *Schedule* (time ahead in green, or behind in red). The XL's default layout has *Back*, *Now* and *Next* side by side in row 2, with *Schedule* at the end of row 1.
- **Video**: *Play video* (lit when a video is ready), *Stop video* and *Rewind video* (lit while one plays; rewinding goes back to the start, ready to play again). They work for dropped and run sheet videos. They aren't in the default layouts: drag them on in the editor.
- **Catch up**: lights up while the timer is running fast or slow after a nudge; press it to jump straight to the adjusted time.
- **Backlight**: steps the deck's brightness 100 → 50 → 25 → 10% for dark venues. You can also set it in the editor, and it's remembered.

**A virtual deck on this computer:** **Use as virtual deck…** in the editor opens the deck being edited in a window of its own, for a touch screen beside the timer or to try a layout: while the editor is open it shows (and runs) your unsaved changes, so you can test before you Save; after that it's simply an on-screen deck. Its menu at the top switches between XL, MK.2 and Mini. **⋯ → Show on a phone** shows a QR code: scan it with a phone and it opens as that deck (sharing is turned on for it). The code disappears the moment a phone picks it up, so nobody passing can use it too; type the number the phone shows into the box that appears (or **Refuse** it). Once it's in, **Revoke** throws it out again (a phone you've let in before connects without a number, so this is where you'd see it); **Show the code again** for another phone, and **Stop sharing** (click twice) signs out every device and makes the old code useless.

**Key images** (in the editor, with a deck connected): if the keys look rotated or mirrored on your deck, step through the choices until the labels read correctly; it's remembered for that kind of deck. (Please tell us which one your deck needed.)

**Disconnect** releases the deck and stops it reconnecting until you click Connect again. **Forget deck** (click twice) removes the browser's permission entirely.

> Key images are checked on real MK.2, XL and Mini decks; the original (v1) deck's are a best guess (use **Key images** if they look wrong).

---

## Videos

Click **video** to open the separate **player window** and the video panel. Drag the player window to the screen it should play on and press **F** for full screen. Its sound goes to the computer's default output, or to the **show** sound card if you've chosen one in the run sheet editor's *Options* → *Sound outputs* (Chrome and Edge; see [the stings guide](docs/stings.md)). To load a video, click **Browse for a video…** in the panel, or drag a video file (or a link to one) onto the timer. Controls appear at the bottom right of the timer:

| | |
|---|---|
| **▶** | Play. The timer counts down the video's length and the message shows **Video:** and the file name. |
| **■** | Stop and unload the video (clears the message and the timer). |
| **⟲** | While playing: back to the start, ready to play again. |
| **Before play: first frame / black** | What the player window shows before the video plays. Remembered for next time. |

Keys pressed in the player window work as if pressed in the timer. Drop another video on either window to replace the current one.

### Recent videos

Every video you play is listed under **Recent videos** in the video panel (click **video**): dropped and browsed files, links and run sheet videos, newest first, with when each was last played. Click **Cue** to load one into the player again, then **▶** to play it; **✕** removes one from the list, **Clear** empties it. The list is kept between sessions (the last 30 videos).

In Chrome and Edge the timer remembers where a file is on your computer rather than copying it. The first time you cue one after reopening the browser, Chrome asks to let the page view the file. If the file has since been moved, renamed or deleted, browse for it again. Other browsers keep a copy of each file in the browser instead (up to 8 GB in all; the oldest copies go first). A video that wasn't kept is marked *not kept*: browse for it or drop it again to play it.

### Videos in the run sheet

In the run sheet editor, click **+ video** on an item (or drop a video file on its row). The file is copied into the browser, so it's still there after a restart; the item takes the video's length as its duration, and its name as the item name if it has none. Give the item a descriptive name: that's the message shown while it plays. Choose **frame** or **black** for what the player shows before it plays.

During the show:

- When the item before a video starts, its video is loaded into the player and waits there (showing its first frame, or black).
- **Next** onto the video item plays it straight away; the timer counts down its length.
- When it finishes, the run sheet stays on that item (timer 0:00) until you press **Next**.
- **Back** stops it and loads it again, ready to replay.

The player window has to be open (click **video** once before the show); if it isn't when a video is coming up, the dashboard says so. While a run sheet video plays, the controls at the bottom right of the timer show **⟲** (rewind) and **■** (stop); once it has been rewound or has finished, **▶** plays it again. The Stream Deck keys do the same. The next item's video, waiting in the player, gets no controls: **Next** plays it.

## Sharing with phones, displays and Companion (experimental)

Click **share** in the button bar to let other devices in. Control the timer from a phone or tablet: start, pause, ±1 minute, catch up, presets, messages, run sheet Back/Next, and a virtual Stream Deck (XL, MK.2 or Mini). The phone shows the live countdown. Phones and tablets can also be **view-only displays**: a big countdown, or the run sheet status for a green room.

1. Click **share** in the timer's button bar. A panel shows a QR code.
2. Choose what the code is for:
   - **Control**: the phone can control the timer.
   - **Countdown**: a view-only countdown and message display. On a computer (a confidence monitor, a screen in another room) it looks exactly like the timer's presenter screen, and **F** toggles full screen; move the mouse to see its controls. On a phone or tablet it uses a touch-friendly layout that follows the timer's **B** (progress bar), **T** (time of day) and **M** (messages: the *Paused* notice) switches.
   - **Run sheet**: a view-only display of now, next, ahead/behind and the schedule, e.g. for a green room or backstage.
   - **Admin**: everything Control can do, every view, and setting up other computers (below). Keep this code for yourself: Control lets someone run the timer without being able to hand it to other devices.
   - **Companion**: for Bitfocus Companion (below) and other automation. The panel shows a link to copy instead of a QR code.
3. Scan it with the phone or tablet. The page opens and connects.

Each kind of code has its own key, and the timer enforces what each can do, even if someone fiddles with the page: view-only devices can't send anything, and only admin phones can set up other computers. The share panel lists each device as *Phone*, *Phone · admin* or *Display · view only*.

The badge at the top of the phone shows how it's connected:

- **⚡ LAN direct:** phone and timer are on the same network, so they talk to each other directly.
- **⚡ direct:** a direct link over the internet (the phone is on another network, mobile data say, and the routers let them connect). Everything works except sending videos from a remote run sheet editor, which needs the same network.
- **via server:** they can't reach each other directly (venue Wi-Fi that keeps devices apart, strict routers). Everything still works through the pairing server. It's small messages only: about 100 bytes a second, or a few hundred with the Stream Deck view open. **Tap the badge** to try a direct link again, for example after joining the venue Wi-Fi (Android phones also try again by themselves when they change network).

**Keyboard:** on a computer (or a tablet with a keyboard), a remote control link takes the timer's own keyboard shortcuts in any view except the run sheet editor: type a duration and Enter, Space to restart, `"` to pause, `'` to undo the pause, the arrows (with Ctrl: a minute), Ctrl+Enter to catch up, **B**/**M**/**T**, **X**, Page Up/Down. Keys that open things on the timer's screen (O, F, R, C, P, the editors) stay on the timer. View-only links never control the timer.

**☰ View** (top right) chooses what the screen shows. A controller can use **Simple controls**, **Stream Deck XL**, **MK.2** or **Mini**, **Countdown display** or **Run sheet display** (on a computer with a mouse: **Run sheet editor**, see below); an admin phone also gets **Admin: set up another computer**; a view-only device only the two displays. The menu also has **Help** (this guide), the **Second tap** setting (below), where the browser supports it, **Install as an app**, and **Unpair this device** (tap twice): the phone forgets the timer and goes back to the code screen; typing a code (or scanning a QR code) pairs it again. The **Stream Deck** views are virtual Stream Decks in three sizes: **XL** (32 keys), **MK.2** (15) and **Mini** (6, handy on a small phone). Each has the same keys as the timer's layout for that model, drawn the same way, including countdown, message, run sheet and keypad keys. Pressing a key does exactly what that key does on a real deck; **Backlight** dims the virtual deck along with a real one. Change the layout in the timer's deck editor (**D**, choosing the model), and the phone follows, even with no real deck connected. The phone remembers which size you chose. Turn the phone sideways for bigger keys: the keys fill the screen and the buttons move into a narrow strip down the side. **Type message** opens a message box on the phone. **Remote** is dimmed, because opening a presenter window needs a click on the timer computer. The phone remembers which view you used last.

The **run sheet display** shows the time of day, what's on now with its countdown, what's next with its planned time, how far ahead or behind the show is, and the whole schedule with planned times. Items that have run are dimmed and show when they actually started. On a tablet held sideways the status is on the left and the schedule on the right. On a controller or admin phone or tablet (not a view-only display) it also has buttons, so a director or second operator can step in: **◀ Back**, **Pause** / **Resume** and **Next ▶**, nudges of **−1 min**, **−10 s**, **+10 s** and **+1 min**, and **Catch up**. A nudge works like the timer's ↑/↓ keys: the countdown runs a little fast or slow until it reaches the new end time; **Catch up** jumps straight there.

**Editing the run sheet from another computer:** on a computer (one with a mouse) opened with a **Control** or **Admin** code, the ☰ View menu offers **Run sheet editor** in place of the display. The quickest way to set one up is from an admin phone: scan the other computer's code and choose **A run sheet editor** (below); it opens straight into the editor. It's the full run sheet editor, the same one **E** opens on the timer, editing the timer's run sheet: change items, paste or import a sheet, Next and Back, jump to an item, the log. A label in its header says *Editing the timer on another computer*. Changes made on either computer show up on the other within a second. You can also add videos to items from there, but only when the badge shows **⚡ LAN direct**: the file goes straight to the timer's computer over the local network (with progress shown in the row) and is stored there. Through the server, adding a video is refused; add it on the timer's computer instead.

**⛶ Full screen** hides the browser bars (Android and tablets). Safari on iPhone can't do that for web pages; instead use **Share → Add to Home Screen** and open the remote from its icon. The simple controls size themselves to fit the screen without scrolling, and switch to two columns on a phone held sideways, a tablet or an almost square folding phone.

**Setting up another computer (Admin):** to make another computer, say a laptop in another room, a remote control or display of this timer without typing a link into it:

1. On that computer, open the timer, click **share** and choose **Control**.
2. On a phone paired with this timer's **Admin** code, choose **☰ View → Admin: set up another computer** and scan the other computer's QR code.
3. The phone shows a 3-digit number: type it into the other computer's share panel (the proximity check, as for any phone). The phone isn't kept as one of that computer's devices.
4. Choose **A remote control**, **A run sheet editor**, **A countdown display** or **A run sheet display**.

The phone gets the link from this timer and passes it to the other computer, which shows a notice for 8 seconds (anyone there can **Cancel**) and then opens it. It's then listed in this timer's share panel, and it remembers the link. The phone needs the other computer's *Control* code because it is telling that computer what to do; a view-only code won't work. The phone uses the browser's built-in QR reader where there is one (Chrome on Android) and otherwise a small bundled reader (jsQR), so iPhones work too.

**For a multi-day event:** the timer keeps the same codes until someone presses **Stop sharing**, and each phone remembers the last link it opened. Install the remote as an app (**☰ View → Install as an app** on Android and in desktop Chrome/Edge; on iPhone, **Share → Add to Home Screen**) and it opens straight into the remote, full screen, already paired. If the timer computer is shut down overnight, phones show *timer offline* and reconnect by themselves when it's opened again the next day. After **Stop sharing**, every phone needs the new QR code.

Buttons and deck keys buzz as soon as you press them (on phones that can vibrate) and act when you lift your finger. A quick tap always counts. If you touched a button by accident, the buzz warns you: keep your finger down, slide it off the button and lift it there, and nothing happens (the button goes dark to show it). If you'd rather Restart and the presets need a second tap within 2 seconds, so a stray touch can't restart a talk, turn on **Second tap** in the ☰ View menu (each phone remembers its own setting; off by default). The phone screen stays on while the page is open. Up to 16 phones and displays can connect at once.

The QR code contains a secret key: anyone with the link can control the timer, so the panel closes itself as soon as a phone connects (open it again with **share** when you want to add another). Every new phone, display or computer also has to pass a **proximity check**: it shows a 3-digit number (deliberately not large: you read it close up, or the person holding it reads it to you over the phone), and it isn't let in until you type that number into the share panel. One wrong number disconnects it; it has to scan or pair again. Devices you've let in stay approved until you press **Stop sharing**. The panel lists every connected device by name (at first the kind of device it is, e.g. *iPhone · Safari*): **Rename** gives it a name you'll recognise (*Sam's phone*, *FOH overlay*), and **Revoke** (click twice) disconnects just that device and takes its approval away, so it would have to pass the proximity check again (it can scan the same QR code and ask). **Known devices, not connected** lists the approved devices that are away, to rename or revoke them too. **Stop sharing** (click twice) signs out every device and makes a new QR code: each has to scan it and pass the proximity check again. **Pause sharing** only disconnects them for now: they keep their approval and come back by themselves on **Resume sharing** (or when you next open the panel). 

### Bitfocus Companion

[Bitfocus Companion](https://bitfocus.io/companion) (Stream Deck and other control surfaces, on any computer) can run the timer through a connection module. It joins the timer like a phone does, so Companion can be on another computer, or on the same one alongside the timer's own Stream Deck support. Companion gets every timer command as an action (start a countdown of any length with a message, pause, nudge, catch up, messages, display switches, run sheet Next/Back, video, keystrokes, raw API commands) and every value the timer publishes as a variable, with feedbacks for paused, under a minute, time up, message showing, behind schedule and so on. Companion can also drive the timer from its own data: a duration or message in a *Start a countdown* action can be a variable or expression from another connection.

1. In the timer, click **share** and choose **Companion**. Copy the link shown.
2. In Companion, add a **Presentation Timer** connection and paste the link into its settings.

It connects within a second or two. The first time, Companion's status shows a 3-digit number to type into the share panel (the proximity check); it's remembered afterwards. The module's own help (in Companion) lists the actions, variables, feedbacks and presets.

**Installing the module:** it isn't in Companion's module store yet. Download the latest `.tgz` from [its releases page](https://github.com/jonathan-annett/companion-module-sophtwhere-presentationtimer/releases) and in Companion choose **Modules → Import module package**. It checks for a newer release once a day and says so in Companion's log, its `module_update` variable and a feedback; install the new `.tgz` the same way. Its source is [its own repository](https://github.com/jonathan-annett/companion-module-sophtwhere-presentationtimer). It is written for Companion 5.1 and should work from 4.3 on.

### Countdown overlay on another computer

A countdown that floats on top of everything on another computer, for example over PowerPoint's Presenter View on the slides computer, so the presenter sees their time there. No keys are needed once it's running.

1. On the other computer, open `overlay.html` next to the timer (the share panel shows the address; on a Cloudflare-hosted timer it's just the site plus `/o`, e.g. `alpha.timed-show.com/o`).
2. On the timer, click **share**, then **Pair a computer**. It shows a 6-digit code that changes every 30 seconds.
3. Type the code on the other computer. They link up straight away and the code disappears from the timer. The other computer then shows a 3-digit number: type it into the timer's share panel (the proximity check), and it connects.
4. Choose a shape (**16:9**, **Square**, **9:16**, or **9:16 stacked**, with the minutes above the seconds for bigger digits in a narrow window; from an hour it shows *1 hr* above *23:59*), whether to show the **message** (along the top, sized to fit) and the **progress shade** (the background fills in as time runs out), then click **Start overlay**. Drag the floating window where you want it and resize it, then minimize the overlay page.

The overlay turns orange under a minute and red when time is up, and greys out while paused. While it floats and this page or the overlay has the keyboard, both show a blinking red ⌨ (with *Warning: timer still owns the keyboard* beside it for a few seconds): click PowerPoint before using the clicker. The progress shade follows the timer's bar switch (**B**), and with its messages switch (**M**) on, the message strip shows the timer's own notices (*Wrap up – last minute*, *Time's up*, *Paused*, or your own words from **notice words**) whenever no message is up. The overlay's own **Message** and **Progress shade** boxes turn them off on that screen only. It can't control the timer. The computer stays paired: next time just open `overlay.html` (it remembers), even after the timer was closed. **Unpair this computer** forgets it; **Stop sharing** on the timer unpairs every device. The code works once, from any network (it can be read out over the phone); the proximity check is what makes sure the right computer gets in. The floating window works best in Chrome or Edge; other browsers get a simpler video overlay.

### Even Realities G2 glasses (beta)

The timer on a pair of [Even Realities G2](https://www.evenrealities.com/) smart glasses, through the **Timed Show** app for the Even app (an Even Hub plugin). It works with timers at **beta.timed-show.com**. It's in beta testing: to get it, [contact the developer](https://github.com/jonathan-annett/timer-beta/issues/new?title=Even%20G2%20beta%20tester) to be added to the Even Hub testers (you'll be asked privately for the email address your Even app uses: don't post it in the issue, which is public). You'll get an invitation email; accept it, then install from the Even app → **Me** → **Beta tester**.

Two roles, and **the timer decides which** (the glasses can only ask):

- **Presenter:** the time left, small and dim, in a corner of the view, brighter in the last minute and when time is up, *paused* while paused, *Standing by* before the show. Next to it, the messages you send them; on their phone the wearer can also choose to see the run sheet item's name and the *last minute* / *time's up* notices. Quiet mode leaves only the countdown. A tap on the glasses hides or shows it. Choose the corner on the phone, or from the glasses' menu (tap, then tap and hold): **Next corner**. If the connection drops, a presenter's countdown carries on and *Timer offline* shows only after a minute (an operator's glasses say so at once). A presenter's glasses can't control the timer. Everything in the glasses' menu (and a presenter's tap) is also a button on the app's phone page.
- **Operator:** the operator's screen in miniature: elapsed and total along the top, the message on screen and the countdown in the middle, started and ends-at times along the bottom (before the show, whether auto start is on). **Three quick taps** (or four or five, or never: set on the phone) go to the next run sheet item. The glasses' menu has **Next item**, **Back**, **Pause / resume**, **Reset show**, **Auto start on / off**, **Minimal view** (just the countdown and the message, in a corner like a presenter's; a 2-second press and hold also toggles it), **Quiet on / off** and **Next corner** (where Minimal view sits; also on the phone). The item's name shows dimmer than a message of yours, and *QUIET* is shown while quiet mode is on.

To pair:

1. On the timer, click **share**, then **Pair a computer** (on a phone or tablet timer: **⋯** → **Let a friend control this timer**). It shows a 6-digit code.
2. In the Even app, open **Timed Show** and type the code (or, with the share panel on **Countdown**, photograph its QR code). Say whether you're the presenter or the operator.
3. The phone shows a 3-digit number (on the phone only, never on the glasses). Type it into the timer's share panel, and under **Show as** choose **Presenter** or **Operator**. It starts on Presenter, whatever the glasses asked for.

The share panel lists the glasses as *glasses · presenter* or *glasses · operator*, with **Make operator** / **Make presenter** to change it at any time; only an operator's glasses are given the means to control the timer. The phone page shows a copy of what the glasses show, and remembers the timer: next time it reconnects by itself. Close the app from the glasses' menu (tap, then tap and hold → close).

### Pairing server

Sharing needs `remote-server.js` running on a server you control (the hosted timer has one). View-only, admin and Companion links and pairing by code need the current version: after updating, restart the service. `curl https://your-server:8443/` shows the version (*protocol 3* supports view-only and admin links, *4* adds Companion, *6* pairing a computer by code), and the timer's share panel warns if the server is too old for the code you've selected. By default the timer looks for it at `wss://<the timer's host>:8443/`; change that under **Server** in the share panel.

```bash
npm install
node remote-server.js --cert fullchain.pem --key privkey.pem --origin https://your-timer-site
```

For a Linux server with Let's Encrypt, `deploy/timer-remote.service` runs it under systemd as a normal user. systemd reads the root-only certificate and hands it to the server. `deploy/certbot-deploy-hook.sh` restarts it after each renewal. Both files have install steps at the top. Open port 8443 in the firewall.

Some venue and corporate networks only allow ports 80 and 443. On those, phones can't reach a server on 8443: use mobile data on the phone, or run the server on 443 behind a reverse proxy.

## Phones and tablets

On a touch screen the controller shows a bottom bar: **Presets**, **Restart** (from the default duration), **Pause** (while paused it reads **Resume** and blinks along with the *ends at* time), **+1 min**, **−1 min**, **⛶** (full screen, where the browser allows it: not on iPhone) and **⋯** (more: **Bar** and **Clock** switches, **Undo pauses** (the timer ends as if it had never been paused), a friend's phone as a remote, and this guide). **Presets** opens a sheet with the built-in durations and any you've added. **Other duration…** there is a keypad: type the minutes (or hours : minutes, e.g. `1:30`), then **▶ Start** to start it, **Set default** to make it the default without starting, or **Save preset** to add it to the sheet. Your own presets are kept on the phone; **Edit** lets you remove them.

**A friend's phone as your remote:** if you're speaking with the timer on your own phone or tablet, tap **⋯ → Let a friend control this timer**. A 6-digit code appears: your friend opens the address shown under it on their phone (on a Cloudflare-hosted timer, the site plus `/control`, e.g. `alpha.timed-show.com/control`) and types the code. (Or tap **Show QR code instead** for them to scan; the panel remembers your choice.) Their phone shows a 3-digit number: type it into your panel to let them in. To take control back, tap **⋯ → Take back control**: their phone is disconnected at once and goes back to the code screen, and the old code and link stop working. **Let a friend control this timer** then starts again with a new code. They get a **remote control** (start, pause, ±1 min, presets, messages, or a virtual Stream Deck) or, with **Countdown display** selected first, a view-only countdown of their own. They can start the talk at the right moment and keep you to time while you speak. It needs the pairing server (see *Sharing with phones, displays and Companion*), which the hosted timer has; the two phones connect directly when they're on the same Wi-Fi, otherwise through it.

The phone's **Back** button closes whatever is open (the guide, the presets, a menu); when nothing is open it does nothing, so a stray press can't leave the timer during a talk. The same goes for the phone remote.

The clock face also responds to two gestures:

| Gesture | Action |
|---|---|
| Double-tap | Start / restart |
| Long-press | Pause / resume |

The first time you open it on a phone, it asks how long your talk is.

---

## Running it yourself

### Static hosting

Copy the contents of `public/` to any static web host. It must be served over **HTTPS**. Everything works on its own except **share**, which also needs the pairing server, `remote-server.js` (see *Pairing server* above). It can run on the same machine as the web host or another one; the timer looks for it on port 8443 of its own host unless told otherwise.

---

## Development

No build step: it's plain HTML, CSS and JavaScript. See [`CLAUDE.md`](CLAUDE.md) for the conventions and [`docs/architecture.md`](docs/architecture.md) for the architecture and known issues before changing anything.

## Licence

MIT. Original timer by Jonathan Annett.

### Third-party code

- **jsQR** 1.4.0 by Cosmo Wolfe (`jsQR.js`): Apache License 2.0, see `jsQR-LICENSE.txt`. Scans QR codes on the phone.
- **qrcodejs** 1.0.0 by Sangmin Shim (davidshimjs) (`qrcode.min.js`): MIT, see `qrcode-LICENSE.txt`. Draws the share panel's QR codes.
- **FileSaver.js** by Eli Grey (`FileSaver.js`): MIT, see `FileSaver-LICENSE.txt`.
- **w3color.js** by w3schools.com (`w3color.js`): colour names for the timer's colour settings, kept with its credit line.
- **Stream Deck protocol:** the USB device IDs and report layouts in `streamdeck.js` follow Julian Waller's [node-elgato-stream-deck](https://github.com/Julusian/node-elgato-stream-deck) (MIT).
- **Music styles of the stock stings:** worked out when stings are added to the site (not in your browser) with the Discogs-EffNet model by the Music Technology Group, Universitat Pompeu Fabra ([essentia.upf.edu/models](https://essentia.upf.edu/models.html)), under its licence, [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) (non-commercial). On alpha only, as a trial, the browser also runs it to listen to your own files ([onnxruntime-web](https://github.com/microsoft/onnxruntime), MIT, loaded from jsDelivr).
- **Assist station** (alpha only): [transformers.js](https://github.com/huggingface/transformers.js) (Apache License 2.0) and OpenAI's Whisper models (MIT), loaded by the browser from jsDelivr and Hugging Face, not served from here.
