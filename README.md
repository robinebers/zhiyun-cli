# zhuyun-cli

Small macOS CLI and background gateway for controlling Zhiyun lights over BLE.

It currently targets the Zhiyun Molus G60 path that was reverse engineered from the app:

- custom GATT service: `FEE9`
- persistent local gateway via macOS LaunchAgent
- CLI commands for power, toggle, brightness, brightness adjustment, color temperature, and live reads

This is an unofficial reverse-engineered project. It was derived from the ZY Vega APK and vibe coded with GPT-5.4 in the Codex app.

## Status

This is macOS-only.

The CLI is built around a persistent local gateway so commands can reuse one BLE session instead of rescanning and reconnecting every time.

## Molus G60 Notes

For the Molus G60, the currently known raw device number is:

```text
0x8003
```

The CLI defaults to that value when you run `device set`, so a normal G60 setup does not need `--device-no`.

Example device registration using a demo peripheral id:

```sh
zhuyun-cli device set --id 0123456789abcdef0123456789abcdef --name "MOLUS G60_DEMO"
```

Do not paste your real device id into docs or screenshots if you do not want to share it.

## Install

Install dependencies:

```sh
bun install
```

Install this repo globally with Bun:

```sh
cd /path/to/zhuyun-cli
bun add --global /path/to/zhuyun-cli
rehash
```

After that, the command should be available as:

```sh
zhuyun-cli
```

To remove the global link later:

```sh
bun remove --global zhuyun-cli
rehash
```

`bun link --global zhuyun-cli` is not the recommended path here.

Bun’s docs say `bun link` supports `--global`, but on this machine with Bun `1.3.10` it produced a broken global binary symlink. `bun add --global /absolute/path/to/repo` worked correctly and created a usable `zhuyun-cli` binary.

References:

- [Bun `bun link` docs](https://bun.com/docs/pm/cli/link)
- [Bun `bun add --global` docs](https://bun.com/docs/pm/cli/add)
- Related upstream Bun package-link failure: [oven-sh/bun issue #18354](https://github.com/oven-sh/bun/issues/18354)

## First-Time Setup

1. Scan for nearby devices:

```sh
zhuyun-cli device scan --name molus
```

2. Save the light you want to control:

```sh
zhuyun-cli device set --id 0123456789abcdef0123456789abcdef --name "MOLUS G60_DEMO"
```

3. Install and start the gateway:

```sh
zhuyun-cli gateway install
```

4. Check status:

```sh
zhuyun-cli gateway status
```

## Commands

Power:

```sh
zhuyun-cli power on
zhuyun-cli power off
zhuyun-cli toggle
```

Brightness:

```sh
zhuyun-cli brightness 50
zhuyun-cli adjust 10
zhuyun-cli adjust -10
```

Color temperature:

```sh
zhuyun-cli temp 5600
```

Live reads:

```sh
zhuyun-cli read power
zhuyun-cli read light
zhuyun-cli read temp
zhuyun-cli status
```

Gateway management:

```sh
zhuyun-cli gateway status
zhuyun-cli gateway restart
zhuyun-cli gateway stop
zhuyun-cli gateway uninstall
```

## Notes

- If commands say the gateway is not running, start or install it again:

```sh
zhuyun-cli gateway start
```

- If the light cannot be found, make sure it is powered on and not currently connected in the mobile app.
- `adjust` reads the current brightness first, then applies the signed delta.
- `toggle` reads the current power state first, then flips it.
