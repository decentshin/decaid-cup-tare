# Dosing Cup Auto Tare for Decaid

A [Decaid](https://github.com/decentespresso/decaid) plugin that tares your scale by itself each time you put your dosing cup on it, and never while you add beans, so you can weigh your beans straight away. The auto tare runs inside Decaid, so it does not depend on the skin. The status messages and the **New dose** button appear under **Dose** in the [Streamline](https://github.com/decentespresso/streamline-js) skin. With a skin that does not show them, switch on *Multiple dose*, so that the empty dosing cup starts a new weighing. If you want, it also sets **Dose** from the beans you weighed, and moves **Drink** to keep your ratio.

**Thank you, Damian Brakel!** The idea for this plugin came from the dose cup feature in his [DSx](https://github.com/Damian-AU/DSx) and [DSx2](https://github.com/Damian-AU/DSx2) skins. See [Credits](#credits).

> **Status: 0.1.5, an early version.** Most of the testing so far was with a simulated scale. Please open an issue with what you find.

## How it works

It works all the time while the machine is awake.

Streamline shows two things in the Dose tile: a short **line** under the label, which you can tap, and a **message** under the value.

| What you do | What the plugin does | Line | Message |
|---|---|---|---|
| Wake the app | Starts watching | `No scale yet` | |
| Switch on the scale, just before or after | Waits for a cup. Ignores bumps and small drift | `Place cup` | |
| Put the dosing cup on | Waits until the weight holds still for 1 second, then tares | `Taring`, then `Add beans` | `Dosing cup tared` |
| Add beans | Leaves the scale alone | `Add beans` | `Beans settled: 18.2 g` |
| Lift the cup and grind | Locks the dose | `New dose` | `Dose set: 18.2 g` for 5 seconds, then `Dose locked: 18.2 g` |
| Put your espresso cup on | **Nothing** | `New dose` | `Dose locked: 18.2 g` |
| Make an espresso | Ends the lock | `Place cup` | |

With *Set Dose automatically* off, the message after the lift is `Beans weighed: 18.2 g`, because Dose is not changed.

**Beans are never tared.** After the tare, nothing is tared until you lift the cup, even when the beans are heavier than the cup.

## The dose lock

After you weigh beans and lift the cup, the plugin does not tare anything and does not touch Dose. An espresso cup is left alone. The lock ends when you make an espresso, when you tap **New dose**, or when the machine wakes up from sleep. Steam and hot water keep it.

| What comes back while locked | Multiple dose off | Multiple dose on |
|---|---|---|
| The dosing cup with the same beans (within 1 g) | `Same beans. Dose kept`. You can top it up | The same |
| The empty dosing cup (within 0.5 g) | Stays locked | Unlocks and starts a new weighing |
| Anything else | Nothing | Nothing |

With **Multiple dose** on:

- **The last dose counts.** Decaid holds one Dose, so after 18.0, 18.5 and 17.5 g it is 17.5 g.
- Ground coffee that you weigh in the dosing cup becomes the new dose. The plugin cannot tell it from beans.
- An espresso cup as heavy as your dosing cup starts a new weighing. Making an espresso into it does not change Dose.

The scale loses its zero when you make a drink, restart the scale or tare it by hand. It then shows the cup and the beans together, such as 125 g, so read the beans in the message. Weighing the same beans again leaves Dose alone.

**Tap the line** to pause the plugin (`Auto tare off`) and tap again to start it. The next wake-up also starts it. While a dose is locked, a tap on `New dose` ends the lock instead.

It does not read or tare the scale while the machine makes espresso, hot water or steam. After a drink it leaves the finished cup alone, so the drink weight stays, and it tares the next cup. Streamline's own tare before each shot is not changed.

## Set Dose and Drink for you (optional)

Both options are off until you switch them on in the plugin's settings.

- **Set Dose automatically**: when you lift the cup off, the weight of the beans is written to **Dose**. The message shows `Dose set: 18.3 g`.
- **Change Drink to keep the ratio**: when Dose is set this way, **Drink** moves too, using the ratio of that moment. At 18 g and 36 g (1:2), weighing 18.5 g of beans gives 37 g. The machine's stop weight moves with it. This option needs the first one.

Good to know:

- **Let the beans rest for a second before you lift.** If the weight was still changing, Dose stays as it was and the message shows `Lifted early. Not saved`.
- Only 5 to 30 g counts as a dose. Otherwise nothing is saved, and the message shows the limit: `Over 30 g limit: 45.0 g` or `Under 5 g limit: 3.2 g`. Streamline accepts no more than 30 g.
- Drink stays as it is when it is 0 (stop at weight off) or when there was no Dose yet.
- Streamline saves the Dose and Drink that you set by hand for each profile. The plugin only changes the current values, so choosing a profile again brings its saved values back.
- `Dose not set` means Decaid refused the change. Set it by hand.

## Install

You need Decaid 0.9.5 or later and a scale that works with Decaid.

**From GitHub:** in Decaid, open **Plugins**, tap the cogwheel, then **Install plugin** > **GitHub Release** and enter `decentshin/decaid-cup-tare`.

Leave the asset name empty. Decaid then finds new versions by itself.

**From a file:** download the ZIP file from the Releases page, then choose **Install plugin** > **ZIP file**. Decaid does not update a plugin that was installed this way.

Load the plugin if it is not running yet, and go back to Streamline.

If another plugin already uses the line or the message in the Dose tile, only one of them is shown. You can move or hide them in Streamline under **Settings > Skin > Plugin Surfaces**. The auto tare works even when its text is hidden.

## Settings

| Setting | Default | |
|---|---|---|
| Dosing cup weight | 0 | The weight of your empty cup. **Recommended.** With a weight here, only that cup is tared (within 3 g). 0 means any cup |
| Lightest cup | 30 g | Anything lighter is never tared. Keep it above your coffee dose. Not used when a dosing cup weight is set |
| Settle time | 1 s | How long the weight must hold still. Use more if it tares too early |
| Set Dose automatically | Off | Writes the weight of the beans to Dose when you lift the cup |
| Multiple dose | Off | Putting the empty dosing cup back unlocks the dose and starts a new weighing |
| Change Drink to keep the ratio | Off | Moves Drink with Dose. Needs *Set Dose automatically* |

## Good to know

- **Wait for `Dosing cup tared` before you pour.** If you pour at once, the weight does not hold still until the beans are in, and the plugin could tare the cup with the beans. Setting your dosing cup weight prevents this.
- **You can tare the empty cup, lift it, fill it and put it back.** It is not tared again if it holds up to 30 g (the *Lightest cup* setting), or any amount when your dosing cup weight is set.
- **A tare by hand while the cup is off** is only recognised for cups over 33 g. With a lighter cup, tare by hand once more when the empty cup is on.
- **Another cup that weighs the same as your last cup with its beans** (within 1 g) is taken for that cup and is not tared. Dose is not changed.
- **With *Multiple dose* on, do not tare the empty scale by hand while a dose is locked.** It looks the same as the empty cup coming back, and a very light espresso cup (under 30 g) could then be weighed as beans.
- **Cups under 30 g** need their weight in the settings. Otherwise the plugin cannot tell a light cup from a dose of beans.
- **The plugin only knows weights.** With no dosing cup weight set, any object of 30 to 400 g is tared, such as a mug or milk poured into a cup on the scale.
- **`Tare failed`** means the scale did not go to zero after two tries. Tare by hand, or tap `Try again`. The next cup is tared as usual.

## Permissions

| Permission | Why |
|---|---|
| `events.machine` | To know when the machine wakes up, sleeps or makes a drink |
| `network.websocket` | To read the live weight from Decaid on the same device |
| `api` | To send the tare to Decaid, to show the status in Streamline and, if switched on, to set Dose and Drink |
| `emit` | To update the status at once |
| `log` | For troubleshooting |

The plugin only talks to Decaid on the same device. It sends nothing to the internet, stores nothing and does not start or stop the machine. With *Change Drink to keep the ratio* on, it changes the weight at which a shot stops.

## Troubleshooting

Open `http://<tablet address>:8080/api/v1/plugins/cup-tare.reaplugin/status` in a browser on the same network. It shows the current phase, the weight and the settings. Please add it to your issue.

## Development

The plugin is one file, `plugin.js`, with no dependencies. The tests use a simulated scale, machine and clock:

```bash
node --test
```

To release a version, set the same number in `manifest.json` and in `VERSION` in `plugin.js`, then make a release with a tag such as `v0.1.5` on the GitHub website, or push the tag. GitHub runs the tests and attaches the ZIP file to the release. Decaid only accepts a release whose tag matches the version in `manifest.json` and that has exactly one ZIP file.

## Changes

See [CHANGELOG.md](CHANGELOG.md).

## Credits

**Thank you to [Damian Brakel](https://github.com/Damian-AU)**, who made the [DSx](https://github.com/Damian-AU/DSx) and [DSx2](https://github.com/Damian-AU/DSx2) skins for the de1app. His dose cup feature gave me the idea for this plugin: save the weight of your cup once, and let the app work out the beans for you.

This plugin brings that idea to Decaid in a different way. DSx2 takes the cup's weight off when it saves the dose. This plugin tares the scale itself when you put the cup on, and then locks the dose. The code was written separately and contains nothing from DSx or DSx2, so please report any problems here and not to Damian.

## Licence

[MIT](LICENSE). Designed by Shinguk Kwon, who works for Decent Espresso, with code written by Claude (AI). This is a personal community plugin, not an official Decent Espresso product.
