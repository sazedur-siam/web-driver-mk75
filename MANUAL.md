# User manual

This manual shows you how to connect your **Lingbao MK75** keyboard to the MK75 Driver website and use its
features. No technical knowledge needed.

**Website:** https://lingbao-mk75-web.vercel.app/

---

## What you need

- A **Lingbao MK75** keyboard.
- A **Windows, Mac, Linux or Chromebook computer**. Phones and tablets don't work.
- One of these browsers: **Google Chrome**, **Microsoft Edge** or **Opera**. Safari and Firefox can't talk to
  keyboards.
- The **USB cable** that came with the keyboard (recommended), or the **2.4 GHz USB receiver**.

---

## Connect your keyboard

### With the USB cable (recommended)

1. Find the small **switch next to the knob** (top right of the keyboard). Slide it to the **middle position**
   (the keyboard icon).
2. Plug the keyboard into your computer with the **USB cable**.
3. Press **Fn + W** on the keyboard (this puts it in Windows mode, which the driver needs; do it on a Mac too).
4. Open **https://lingbao-mk75-web.vercel.app/** in Chrome, Edge or Opera.
5. Click the green **Connect keyboard** button.
6. A small window from the browser appears with a list of devices. Click your keyboard (it may be called
   **MK75**, **USB Keyboard** or similar), then click **Connect**.
7. Done: the sections appear in the sidebar on the left (Profiles, Lighting, Per-key RGB…). You're connected.

**Next time**, just click **Reconnect MK75** on the start page. No list to choose from.

![Start page with the Connect keyboard button](public/manual/start.webp)
*The start page: click Connect keyboard (top right).*

### With the 2.4 GHz receiver

1. Slide the switch next to the knob to **2.4G**.
2. Plug the small **USB receiver** into your computer.
3. If the keyboard was never paired with this receiver: hold **Fn + `** (the key left of 1) for **3 seconds**
   until the light blinks.
4. Open the website, click **Connect keyboard**, choose the **receiver** in the list, and click **Connect**.

Over 2.4 GHz everything works, including saving macros.

### With Bluetooth (experimental)

1. Slide the switch to **BT**, then hold **Fn + 1** (or 2 or 3) for **3 seconds** to pair.
2. Pair **"MK75-5.0"** in your computer's Bluetooth settings first.
3. Then click **Connect keyboard** on the website and choose the MK75.

If the keyboard doesn't show up in the list over Bluetooth, use the cable or receiver instead.

### Before you change anything: make a backup

Go to the **Backup & log** tab and click **Download backup**. Keep the file. If you ever don't like your
changes, click **Load backup…** and restore it.

![Backup & log tab](public/manual/backup.webp)
*Backup & log: Download backup saves your setup; Load backup… restores it.*

---

## Everyday tasks

### Change the lighting effect
1. Open the **Lighting** tab.
2. Click an effect (for example **Rainbow** or **Respire**).
3. Choose brightness, speed and colour on the right. The animated keyboard above them previews the effect as
   you change it. For effects that react to typing (Reaction, Ripples shining…), type or click a key to try
   them. The preview is an approximation; the keyboard draws the real effect.
4. Click **Save to keyboard**.

![Lighting tab](public/manual/lighting.webp)
*Lighting: pick an effect on the left, set brightness, speed and colour on the right, then Save to keyboard.*

### Give each key its own colour
1. Open **Per-key RGB**.
2. Click keys (or drag across several) to select them. Pick a colour and click **Paint selected**.
3. Shortcuts: **Select region** (for example WASD), **Apply gradient**, or **Match a colourway** for your
   keyboard's colours.
4. Click **Save to keyboard & activate Self-define**.

You can also put a **picture or GIF** on your keys: scroll down to **Image / GIF to keys** and choose a file.

![Per-key RGB tab](public/manual/per-key.webp)
*Per-key RGB: select keys, pick a colour, paint. Region buttons and gradients save time.*

### Change the side lights

The MK75 has light bars on both sides. Open **Side lights** and click a **Mode** (Off, Flow, Neon, Steady,
Breathe) or a **Colour** (red, green, blue, yellow, purple, cyan or white), or move the **Brightness** and **Speed**
sliders. Each change is sent right away, and the keyboard blinks its lights once while it applies it. The colour
shows in Steady and Breathe; speed shows in the moving modes.

If you change the side lights on the keyboard instead (**Fn + Right Shift**, **Fn + /**, **Fn + Right Alt**, **Fn +
Right Ctrl**), click **Refresh** to see it in the tab. The keyboard saves a brightness or speed change only at your
next mode or colour change, so Refresh can show the old level until then.

This works on current MK75s (with the cable, the 2.4 GHz receiver or Bluetooth). It's new, so if a click doesn't
change the lights, please use **Report an Issue**. Saved profiles and backups include the side lights.

![Side lights tab](public/manual/side-lights.webp)
*Side lights: pick a mode and colour, then set brightness and speed. The shortcuts on the right do the same from the keyboard.*

### Light shows, music and more (Live effects)
1. Open **Live effects**.
2. Choose a type:
   - **Real-time effects:** animated patterns
   - **Music:** lights move to your music (click *Share system / tab audio…* first)
   - **Screen sync:** colours follow your screen
   - **Signals:** timer, clock or battery shown on the keys
   - **Custom:** design your own effect
3. Click **▶ Start**. Click **■ Stop** to go back to your saved lighting.

Live effects run from your computer, so **keep the website open** while you use them.

![Live effects tab](public/manual/live-effects.webp)
*Live effects: the preview shows what your keyboard is doing. ■ Stop returns to your saved lighting.*

### Change what a key does
1. Open **Key mapping** and click the key you want to change.
2. Choose its new job: press a key combination, pick a media key (volume, play/pause), a mouse button, a shortcut,
   or a macro. You can also **Disable** it.
3. Click **Save to keyboard**.

To change the whole layout (Colemak, Dvorak, Mac-style keys), use the **Layout** box on the same tab.

To change what a key does **while Fn is held** (for example Fn + F12), click **Fn layer** first (experimental,
current MK75 boards). The mode, pairing and battery keys are locked so you can't lose them, and **Restore Fn layer**
puts back the Fn layer as the app first read it.

![Key mapping tab](public/manual/key-mapping.webp)
*Key mapping: click a key (here Caps Lock), choose its new job below, then Save to keyboard.*

### Game mode
Game mode has its own section in the sidebar. Make a **setup** for each kind of game, then click **Game mode** at
the top of the page before you play. Click **Game mode on** again after playing to put back exactly what it changed.
If you changed one of those keys yourself in between, game mode leaves your change alone and tells you.

1. Open **Game mode**. Pick a setup, or make one with **+ New setup…** (start from Basic, Shooter, MOBA / RTS,
   Lights off or Blank, or copy the current one). Give it a name.
2. **Keys while gaming:** click a key on the drawing, then **Turn off while gaming**, or swap it for another key:
   click **Swap: press the new key** and press it (combinations like Ctrl + C work), or pick from **Swap to key…**
   or **Swap to media key…**. The quick toggles turn off Win, Caps Lock, Left Alt, Tab or Esc in one click. Red keys
   are off, gold keys are swapped.
3. **Lighting while gaming:** **Keep current**, **Key colours** (pick a colour group, then click keys to add or
   remove them; drag across keys to add several), or a **Built-in effect** with its brightness, speed and colour.
   **Off (lights out)** turns the lighting off.
4. Tick **Never sleep while gaming** to keep a wireless keyboard awake.
5. Click **Turn on** (or **Game mode** at the top; the gear next to it opens this section).

- Setups can't be edited while game mode is on. Turn it off first.
- Mouse buttons and macros aren't offered here; set those on the **Key mapping** tab.
- The keyboard remembers game mode when you unplug it. This browser remembers what to put back, so turn it off from
  the same browser.
- **Key colours** replaces the keyboard's Self-define colours. When game mode goes off they come back from this
  browser's **Per-key RGB** editor.
- The keyboard's own <kbd>Fn</kbd>+<kbd>Win</kbd> lock still works in game, without switching to the browser.
- Setups are saved in this browser and in backups from the **Backup & log** tab.

![Game mode section](public/manual/game-mode.webp)
*Game mode: pick or make a setup, choose its keys and lighting, then turn it on.*

### Make a macro (one key types many keys)
1. Open **Macros** and click **New macro**.
2. Click **● Record**, type your keys, then click **■ Stop recording**. Or click **New from text…** and just type
   the text you want the key to type.
3. Click **Save macro**.
4. Go to **Key mapping**, click a key, choose your macro under **Macro**, click **Assign macro**, then **Save
   to keyboard**.

Macros save over the cable or the 2.4 GHz receiver. On current MK75 boards the repeat choices are **Play once**,
**Repeat until any key** and **Toggle** (press the key again to stop).

![Macros tab](public/manual/macros.webp)
*Macros: a macro made with New from text…. Each step and its delay can be edited.*

### Save and switch setups (Profiles)
1. Set up the keyboard the way you like.
2. Open **Profiles**, type a name (for example "Gaming") and click **Save as profile**.
3. Later, click **Apply** on any profile to put it back on the keyboard.

Use **Share link** to send a setup to a friend. Opening the link shows a preview with an **Apply** button.

![Profiles tab](public/manual/profiles.webp)
*Profiles: Apply puts a saved setup on the keyboard. The Preset gallery has ready-made looks.*

### Test your keys
Open **Key tester** (or **Open key tester** on the start page; no connection needed). Press every key: working keys
turn green. Keys that "double type" turn red. This is handy after changing switches.

![Key tester tab](public/manual/key-tester.webp)
*Key tester: keys you've pressed turn green with a press count. Red means a switch double-types.*

### Battery and Eco mode
Open **Battery** in the sidebar (supported on current MK75 boards over the USB cable, 2.4 GHz receiver and Bluetooth):
- **Now & Refresh:** see the battery percentage, whether it's charging or full, **Time left in use** (based on your
  actual drain on 2.4 GHz or Bluetooth), or **Time to full** while charging. Click **↻ Refresh** to read it immediately.
- **History & drain table:** a chart of the last 24 hours, 7 days or 30 days, plus a table comparing how fast the
  battery drains on 2.4 GHz vs Bluetooth with lights on, lights off, or live effects running. Only time with the
  website open and connected is recorded.
- **Eco mode:** tick **Automatically save power when battery is low** to dim or turn off the backlight and side
  lights, shorten the sleep timer, and slow or pause live effects below your chosen percentage (for example 20 %).
  When you plug in the cable (or charge back up), Eco mode puts your previous settings back and leaves anything you
  changed yourself alone. Use **Try it now** to test your Eco setup anytime.
- **Notifications:** turn on browser alerts for low battery (20 % and 10 %) and **fully charged** so you know when
  to unplug the cable.

### Install it like an app
Click **Install app** at the top (Chrome or Edge). It then opens from your Start menu or Dock in its own window and
works offline.

---

## Good to know

- **Your settings stay on the keyboard.** After you click Save, you can close the website, unplug the keyboard or
  use another computer. Your lighting, key changes and macros stay.
- **Only live effects need the website open.** The keyboard can't play them by itself.
- **Pick the colour theme** of the website at the top (it matches the MK75 colourways). On your first visit the site
  asks which colourway you own.
- **The keyboard's own shortcuts** (Fn + keys) are listed in the **Device** tab.

---

## Troubleshooting

**The "Connect keyboard" button is grey or nothing happens.**
Use Chrome, Edge or Opera on a computer. Safari, Firefox and phones aren't supported.

**My keyboard isn't in the list.**
- Check the switch is in the **middle position** (cable) or **2.4G** (receiver).
- Press **Fn + W**, then try again.
- Try another USB port or cable.
- On Linux, see "Linux permissions" in the README.

**It says "Could not open the keyboard" or "Failed to open the device".**
The browser found the keyboard, but your computer wouldn't let it in.
- Close anything else that uses the keyboard's settings: the official LINGBAO driver, OpenRGB, or this website
  in another tab or window. Then try again.
- **Mac:** open **System Settings → Privacy & Security → Input Monitoring**, turn on your browser, then quit the
  browser fully (**Cmd + Q**) and open it again. This lets the browser read keyboard input in general, so you can
  turn it off again when you're done.
- **Linux:** see "Linux permissions" in the README.

**It says the keyboard isn't connected (2.4 GHz).**
The keyboard is asleep or not paired. Press any key to wake it, or pair again (switch on **2.4G**, hold
**Fn + `** for 3 seconds).

**Saving macros doesn't work.**
If the app says the macros are too long, shorten or remove some: the keyboard holds 4 KB of macros (about 1,000
key events). If it says the receiver type can't store them, connect the USB cable instead.

**Live effects stopped.**
They only run while the website is open. Start them again from **Live effects**.

**Something looks wrong after a change.**
Restore your backup (**Backup & log → Load backup…**), or reset the keyboard with the official LINGBAO Windows
driver.

---

## Report a problem

Click **Report an Issue** at the bottom of any page (or in **Backup & log**):
1. Give it a short title and describe what happened.
2. Leave **Include diagnostics** ticked. It adds technical details that help fix the problem.
3. Click **Continue on GitHub**. A new issue opens with everything filled in.
4. Add screenshots by pasting or dragging them into the text box, then click **Submit new issue**.

You need a free GitHub account to submit. You can also see existing reports at
https://github.com/sazedur-siam/web-driver-mk75/issues.

![Report an Issue form](public/manual/report.webp)
*Report an Issue: fill in what happened, then Continue on GitHub and add screenshots there.*

---

## Frequently asked questions

**Is it safe?** The website sends the keyboard the same commands as the official driver and only changes the
settings you change. Still, keep a backup.

**Do I need to install anything?** No. Optionally click **Install app** to keep it like a normal program.

**Does it work without internet?** Once you've opened it (or installed it), yes.

**Is it official?** No. It's an unofficial tool made by a fan and not affiliated with Lingbao.
