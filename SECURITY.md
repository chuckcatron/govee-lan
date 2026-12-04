# Security

govee-lan controls lights on your home network, and its web page can be
reached from phones, so security reports are welcome.

**Please don't open a public issue for a security problem.** Report it
privately instead: on GitHub, open the repository's **Security** tab and choose
**Report a vulnerability**. You'll get an answer within a week.

Worth knowing when you look:

- The web page lets in the computer it runs on, and any other device only with
  the key from `govee ui link`, kept in an HttpOnly, SameSite=Strict cookie.
- Requests must name an expected host, which blocks DNS rebinding, and
  cross-site requests are refused.
- The Govee API key is read from `GOVEE_API_KEY`, the macOS Keychain or a file
  with mode 600, and is never sent anywhere but Govee's API.
- The Govee LAN protocol itself has no authentication: anything on your
  network can control the lights directly. That is Govee's design, not
  something this project can fix.
