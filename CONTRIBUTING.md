# Contributing

Thanks for helping. The most useful thing you can do is try it with your own
Govee lights and say how it went.

## Report your model

Open an issue with the **Model report** template: the model number (H6199,
H805A…), and what worked and what didn't. Each report grows the table of
tested models in the README.

## Code

```bash
git clone https://github.com/chuckcatron/govee-lan.git
cd govee-lan
npm install
npm test && npm run typecheck
```

- **No runtime dependencies.** The app uses only Node's standard library.
  Test and type-check tools are fine as dev dependencies.
- Plain JavaScript (`.mjs`) with JSDoc types, checked by `tsc` in strict mode.
  No build step.
- Tests use Node's test runner, with a fake light (`test/fake-device.mjs`) and
  a fake Govee cloud (`test/fake-cloud.mjs`), so they need no real lights.
- The web page loads no outside resources and runs under a strict Content
  Security Policy: no inline scripts or styles.
- Keep messages short and plain: they are read on a phone, often by someone who
  didn't install the app.

Open an issue before a large change, so we can agree on the approach first.
