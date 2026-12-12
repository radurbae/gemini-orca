#!/usr/bin/env node

import { listenLocalUiServer } from "./local-ui.js";

const server = await listenLocalUiServer();
const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("Local UI server did not start listening");
}
console.log(`Gemini–Orca local UI: http://127.0.0.1:${address.port}`);
console.log("Bound to 127.0.0.1 only. Keep worker-start disabled except for disposable Runs.");
