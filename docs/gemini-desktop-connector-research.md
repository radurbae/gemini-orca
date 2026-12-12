# Gemini Desktop connector research

Research date: 2026-12-12

## Finding

The local `/Applications/Gemini.app` is Google's native macOS app: its bundle identifier is `com.google.GeminiMacOS`, version `1.153.4.1690`. Its registered URL schemes are `googlegemini` and `comgooglegemini` (local `Info.plist` inspection). These schemes are app registrations, not a documented prompt/response API.

Google describes the desktop app as a user-facing assistant with keyboard invocation, screen sharing, voice input, and Tasks that can work across desktop apps. The official Mac help describes user-driven chat and Speak to Window. The reviewed documentation does not specify a supported external interface for submitting arbitrary prompts and retrieving structured responses from another process. [Gemini desktop product page](https://gemini.google/desktop/), [Gemini app on Mac help](https://support.google.com/gemini/answer/17011627?hl=en)

The app's ability to operate other apps is not equivalent to an inbound connector for Orca. Driving its controls through Apple Events, accessibility, or simulated keystrokes would be GUI automation, not a documented integration contract; it would need separate reliability and safety validation.

## Supported alternatives

- **Gemini API:** Google's developer documentation provides a supported SDK/REST interface for model interactions and agent workflows. This uses developer API authentication and is separate from controlling the signed-in desktop app. [Gemini API documentation](https://ai.google.dev/gemini-api/docs)
- **Gemini CLI:** Google's `google-gemini/gemini-cli` repository describes an open-source terminal agent. The local `gemini --help` reports headless prompt mode, JSON/stream-JSON output, ACP, and MCP management; local version is `0.73.0`. [Official Gemini CLI repository](https://github.com/google-gemini/gemini-cli)

## Recommendation for this repository

Do not treat Gemini Desktop's private URL schemes or GUI controls as a production connector. Keep the Desktop app available for a human operator, but use a documented machine interface, preferably Gemini CLI ACP or the Gemini API, as the model adapter. The Orca bridge should remain the only component that validates model output and performs Orca actions.

The existing `GeminiWebConnector` remains a browser-based prototype and is not the Desktop app connector. No Desktop automation or Orca worker was run for this research. The bridge-only permission gap and unmeasured G3 cost budget remain independent production blockers.
